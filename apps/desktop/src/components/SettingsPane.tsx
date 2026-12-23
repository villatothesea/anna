import { cleanup, computed, createMotion, Easing, effect, Picker, platform, Scroll, signal, Text, untracked, View } from "nsh";
import type { JSX, ScrollRef, WheelEvent } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { LazyCollapsible } from "./MeasuredReveal";
import {
  USER_NAME_MAX_LENGTH,
  type AnnaStore,
} from "../client/annaClient";
import { IDE_DISPLAY_NAME } from "../client/defaults";
import type {
  ChatRailPosition,
  CliDriverId,
  CliUpdateInfo,
  DiffStatDisplayMode,
  IdeId,
  PermissionPolicy,
  SettingsTabId,
  ThinkingLevel,
} from "../client/types";
import { resolveThemeName, t, type Locale, type NoParamTranslationKey } from "../i18n";
import {
  animateNextLayout,
  HOVER_TRANSITION,
  isAppMotionReduced,
  LAYOUT_FAST_TRANSITION,
} from "../theme/motion";
import {
  MATTE_GRAIN_OPACITY_MAX,
  MATTE_GRAIN_OPACITY_MIN,
  formatMatteGrainOpacity,
  parseMatteGrainOpacityInput,
  type MatteGrainDensity,
  type MatteGrainScope,
} from "../theme/matteGrain";
import {
  SCENE_BACKDROP_MAX_PICK_BYTES,
  SCENE_BACKDROP_PRESETS,
  SCENE_BACKDROP_SCRIM_PERCENT_MAX,
  SCENE_BACKDROP_SCRIM_PERCENT_MIN,
  SCENE_BACKDROP_SCRIM_PRESETS,
  clampSceneBackdropScrimOpacity,
  encodeImageBytesToDataUrl,
  matchSceneBackdropPreset,
  parseSceneBackdropScrimPercentInput,
  summarizeSceneBackdropPath,
} from "../theme/sceneBackdrop";
import {
  ACCENT_THEMES,
  BUILTIN_TRI_ROLE_PRESETS,
  CORNER_RADIUS_MAX,
  CORNER_RADIUS_MIN,
  FONT_MONO,
  FONT_SANS,
  FONT_SIZE_DELTA_MAX,
  FONT_SIZE_DELTA_MIN,
  LAYOUT_SPACE,
  SPACE,
  SURFACE_THEMES,
  TYPE_SCALE,
  fontSizeDelta,
  formatCornerRadius,
  formatFontSizeDelta,
  fs,
  getTriRolePreset,
  lh,
  parseCornerRadiusInput,
  parseFontSizeDeltaInput,
  resolveSurfaceModeTokens,
  resolveTriRolePaletteTokens,
  setFontSizeDelta,
  shouldSuppressScrollCardShadow,
  stepFontSizeDelta,
  type NordPalette,
  type SidebarRailStyle,
  type ThemeMode,
  type TriRoleThemePresetId,
  floatingSurfaceStyle,
} from "../theme/nord";
import { computeHorizontalWheelScrollTarget } from "./BriefingV2Board";
import { isCliUpdateVersionIgnored } from "../../../../packages/shared/src/cli-update-policy";
import { sortCliProvidersAlpha } from "../../../../packages/shared/src/quota";
import { resolveCardChrome } from "./BriefingBoard";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { structuralActionButtonStyle } from "./Button";
import { ProviderLogo, SolarIcon } from "./Icons";
import { CompactModelPickerTrigger } from "./ModelPicker";
import { ProviderInstallBox, ProvidersEmptyBanner } from "./SettingsProviderInstallBox";
import { CliTierTag, ProviderQuotaSettingsDetail, resolveCliAccountView } from "./quota";
import { SettingsFastshCard } from "./SettingsFastshCard";
import { SettingsCargoToolCard } from "./SettingsCargoToolCard";
import { SettingsCustomToolsSection } from "./SettingsCustomToolsSection";
import { SettingsMcpTab } from "./SettingsMcpTab";
import { SettingsOrchestrationTab } from "./SettingsOrchestrationTab";
import { SettingsRemoteTab } from "./SettingsRemoteTab";
import { SettingsPluginsTab } from "./SettingsPluginsTab";
import {
  SettingsExpandChevron,
  settingsCollapsibleBodyStyle,
  settingsCollapsibleCardStyle,
} from "./SettingsCollapsibleCard";
import { SettingsAboutTab } from "./SettingsAboutTab";
import type { PluginManager } from "../plugins/host/manager";
import {
  createSlidingTabs,
  SegmentedControl,
  segmentedLabelColorTransition,
  segmentedThumbRadius,
  segmentedTrackRadius,
  SlidingTabContent,
  SlidingTabStrip,
} from "./SlidingTabs";
import { glideScroll } from "../theme/glideScroll";

/**
 * Shared compact numeric input + ▲/▼ stepper used identically by Font Size Offset and Corner Radius.
 */
export function NumericStepper(props: {
  testID: string;
  inputTestID: string;
  incTestID: string;
  decTestID: string;
  incLabel: () => string;
  decLabel: () => string;
  value: () => number;
  min: number;
  max: number;
  maxLength?: number;
  format: (value: number) => string;
  parse: (raw: string, fallback: number) => number;
  onChange: (next: number) => void;
  palette: () => NordPalette;
}) {
  const draft = signal<string | null>(null);
  const atMin = () => props.value() <= props.min;
  const atMax = () => props.value() >= props.max;

  const handleInputChange = (raw: string) => {
    draft.set(raw);
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "+" || trimmed === "-") return;
    const normalized = trimmed
      .replace(/^\+/, "")
      .replace(/\s*px$/i, "")
      .trim();
    if (/^-?\d+$/.test(normalized)) {
      props.onChange(props.parse(trimmed, props.value()));
    }
  };

  const commitDraft = () => {
    const raw = draft();
    if (raw === null) return;
    props.onChange(props.parse(raw, props.value()));
    draft.set(null);
  };

  const handleInc = () => {
    if (atMax()) return;
    draft.set(null);
    props.onChange(Math.min(props.max, props.value() + 1));
  };

  const handleDec = () => {
    if (atMin()) return;
    draft.set(null);
    props.onChange(Math.max(props.min, props.value() - 1));
  };

  const innerRadius = () => Math.max(0, props.palette().radius.sm - 1);

  return (
    <View
      testID={props.testID}
      style={{
        flexDirection: "row",
        alignItems: "stretch",
        backgroundColor: props.palette().bgInput,
        borderWidth: 1,
        borderColor: props.palette().lineDefault,
        borderRadius: props.palette().radius.sm,
        flexShrink: 0,
      }}
    >
      <View
        style={{
          width: Math.max(54, fs(12) * 3 + 22),
          justifyContent: "center",
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderTopLeftRadius: innerRadius(),
          borderBottomLeftRadius: innerRadius(),
        }}
      >
        <Input
          testID={props.inputTestID}
          value={draft() !== null ? draft()! : props.format(props.value())}
          maxLength={props.maxLength ?? 5}
          submitBehavior="blurAndSubmit"
          onChange={(e) => handleInputChange(e.value)}
          onSubmit={commitDraft}
          onBlur={commitDraft}
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(12),
            fontWeight: "600",
            color: props.palette().textPrimary,
            textAlign: "center",
            minHeight: Math.max(20, lh(18)),
            borderWidth: 0,
            paddingHorizontal: 0,
            paddingVertical: 0,
          }}
        />
      </View>

      <View
        style={{
          width: 24,
          borderLeftWidth: 1,
          borderLeftColor: props.palette().lineDefault,
          flexDirection: "column",
        }}
      >
        <View
          role="button"
          testID={props.incTestID}
          accessibilityLabel={props.incLabel()}
          accessibilityState={{ disabled: atMax() }}
          onPress={handleInc}
          hoverStyle={atMax() ? undefined : { backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flex: 1,
            minHeight: 13,
            alignItems: "center",
            justifyContent: "center",
            borderBottomWidth: 1,
            borderBottomColor: props.palette().lineSubtle,
            borderTopRightRadius: innerRadius(),
            opacity: atMax() ? 0.35 : 1,
            cursor: atMax() ? "default" : "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: 8,
              lineHeight: 10,
              color: atMax() ? props.palette().textFaint : props.palette().textPrimary,
            }}
          >
            ▲
          </Text>
        </View>
        <View
          role="button"
          testID={props.decTestID}
          accessibilityLabel={props.decLabel()}
          accessibilityState={{ disabled: atMin() }}
          onPress={handleDec}
          hoverStyle={atMin() ? undefined : { backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flex: 1,
            minHeight: 13,
            alignItems: "center",
            justifyContent: "center",
            borderBottomRightRadius: innerRadius(),
            opacity: atMin() ? 0.35 : 1,
            cursor: atMin() ? "default" : "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: 8,
              lineHeight: 10,
              color: atMin() ? props.palette().textFaint : props.palette().textPrimary,
            }}
          >
            ▼
          </Text>
        </View>
      </View>
    </View>
  );
}

/**
 * Numeric input + ▲/▼ stepper for global `fontSizeDelta` (`+0` .. `+8`, default/min `0`).
 */
export function FontSizeDeltaStepper(props: {
  palette: () => NordPalette;
  locale: () => Locale;
}) {
  return (
    <NumericStepper
      testID="settings-font-size-stepper"
      inputTestID="settings-font-size-input"
      incTestID="settings-font-size-inc"
      decTestID="settings-font-size-dec"
      incLabel={() => t(props.locale(), "settings.fontSizeDeltaInc")}
      decLabel={() => t(props.locale(), "settings.fontSizeDeltaDec")}
      value={() => fontSizeDelta()}
      min={FONT_SIZE_DELTA_MIN}
      max={FONT_SIZE_DELTA_MAX}
      maxLength={4}
      format={formatFontSizeDelta}
      parse={parseFontSizeDeltaInput}
      onChange={(next) => {
        if (next === fontSizeDelta() + 1) {
          stepFontSizeDelta(1);
        } else if (next === fontSizeDelta() - 1) {
          stepFontSizeDelta(-1);
        } else {
          setFontSizeDelta(next);
        }
      }}
      palette={props.palette}
    />
  );
}

/**
 * Numeric input + ▲/▼ stepper for global `cornerRadius` (`0px` .. `16px`, `0px` = sharp, default `6px`).
 */
export function CornerRadiusStepper(props: {
  value: () => number;
  onChange: (next: number) => void;
  palette: () => NordPalette;
  locale: () => Locale;
}) {
  return (
    <NumericStepper
      testID="settings-corner-radius-stepper"
      inputTestID="settings-corner-radius-input"
      incTestID="settings-corner-radius-inc"
      decTestID="settings-corner-radius-dec"
      incLabel={() => t(props.locale(), "settings.cornerRadiusInc")}
      decLabel={() => t(props.locale(), "settings.cornerRadiusDec")}
      value={props.value}
      min={CORNER_RADIUS_MIN}
      max={CORNER_RADIUS_MAX}
      maxLength={5}
      format={formatCornerRadius}
      parse={parseCornerRadiusInput}
      onChange={props.onChange}
      palette={props.palette}
    />
  );
}

const SETTINGS_TABS: readonly { id: SettingsTabId; labelKey: NoParamTranslationKey; testID: string }[] = [
  { id: "providers", labelKey: "settings.tabProviders", testID: "settings-tab-providers" },
  { id: "orchestration", labelKey: "settings.tabOrchestration", testID: "settings-tab-orchestration" },
  { id: "guardrails", labelKey: "settings.tabGuardrails", testID: "settings-tab-guardrails" },
  { id: "mcp", labelKey: "settings.tabMcp", testID: "settings-tab-mcp" },
  { id: "remote", labelKey: "settings.tabRemote", testID: "settings-tab-remote" },
  { id: "fastsh", labelKey: "settings.tabFastsh", testID: "settings-tab-fastsh" },
  { id: "plugins", labelKey: "settings.tabPlugins", testID: "settings-tab-plugins" },
  { id: "about", labelKey: "settings.tabAbout", testID: "settings-tab-about" },
];

const THINKING_OPTIONS: readonly { id: ThinkingLevel; labelKey: NoParamTranslationKey }[] = [
  { id: "off", labelKey: "thinking.off" },
  { id: "low", labelKey: "thinking.low" },
  { id: "medium", labelKey: "thinking.medium" },
  { id: "high", labelKey: "thinking.high" },
  { id: "extra", labelKey: "thinking.extra" },
];

function formatCliVersion(v: string | null | undefined): string {
  const clean = (v ?? "").trim().replace(/^v/i, "");
  return clean ? `v${clean}` : "";
}

function cliUpdateAvailableLabel(
  locale: Locale,
  upd: CliUpdateInfo,
  fallbackInstalled?: string,
): string {
  const from = formatCliVersion(upd.installedVersion || fallbackInstalled);
  const to = formatCliVersion(upd.latestVersion);
  if (from && to) {
    return t(locale, "settings.providersUpdateBadge", { from, to });
  }
  if (to) {
    return t(locale, "settings.providersUpdateBadgeTo", { to });
  }
  return t(locale, "settings.providersUpdateIdleBtn");
}

/**
 * Compact green breathing upward-arrow trigger shown on collapsed CLI cards when an update is available.
 * Clicking upgrades immediately without toggling card expansion; respects `reduceMotion()`.
 */
function BreathingUpdateArrow(props: {
  testID: string;
  label: () => string;
  palette: () => NordPalette;
  onPress: () => void;
}) {
  const pulseMotion = createMotion({ initial: { opacity: 1, scale: 1 } });

  effect(() => {
    const reduced = isAppMotionReduced();
    if (reduced) {
      pulseMotion.stop();
      void pulseMotion.play({
        keyframes: { opacity: [1, 1], scale: [1, 1] },
        duration: 1,
      });
      return;
    }
    // C-158: Breathe twice on update detection then settle at static highlight (no Infinity wakeups).
    void pulseMotion.play({
      keyframes: {
        opacity: [1, 0.45, 1],
        scale: [1, 1.08, 1],
      },
      duration: 1600,
      easing: Easing.inOut(Easing.sin),
      iterations: 2,
    });
  });

  cleanup(() => {
    pulseMotion.stop();
  });

  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityLabel={props.label()}
      tooltip={
        <Tooltip
          placement="top"
          offset={6}
          delay={160}
          style={{
            ...floatingSurfaceStyle(props.palette()),
            borderRadius: props.palette().radius.sm,
            paddingHorizontal: 7,
            paddingVertical: 3,
          }}
        >
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
            {props.label()}
          </Text>
        </Tooltip>
      }
      onPress={(e) => {
        (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
        props.onPress();
      }}
      hoverStyle={{ backgroundColor: props.palette().greenTint }}
      style={{
        ...HOVER_TRANSITION,
        width: 22,
        height: 22,
        borderRadius: props.palette().radius.sm,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "transparent",
        cursor: "pointer",
        flexShrink: 0,
      }}
    >
      <View
        style={{
          alignItems: "center",
          justifyContent: "center",
          ...pulseMotion.style,
        }}
      >
        <SolarIcon name="arrow-up" size={12} color={props.palette().greenText} />
      </View>
    </View>
  );
}

const IDE_OPTIONS: readonly IdeId[] = ["vscode", "cursor", "zed", "rustrover"];
const PERMISSION_OPTIONS: readonly {
  id: PermissionPolicy;
  labelKey: NoParamTranslationKey;
  descKey: NoParamTranslationKey;
}[] = [
  { id: "bypass", labelKey: "permission.bypass", descKey: "permission.bypassDesc" },
  { id: "askOnWrite", labelKey: "permission.askOnWrite", descKey: "permission.askOnWriteDesc" },
  { id: "readOnly", labelKey: "permission.readOnly", descKey: "permission.readOnlyDesc" },
];

/** Formats a CLI provider version string cleanly without prefixing `v` onto `"not installed"` or non-semver labels. */
export function formatProviderVersionLabel(version: string, locale: Locale): string {
  const raw = (version ?? "").trim();
  if (!raw || /^not[\s_-]?installed$/i.test(raw)) {
    return t(locale, "settings.providersNotInstalled");
  }
  if (/^v\d/i.test(raw)) return raw;
  if (/^\d/.test(raw)) return `v${raw}`;
  return raw;
}

const ACCENT_ORGANIC_BAR_HEIGHTS = [
  36, 28, 44, 32, 40, 26, 46, 34, 38, 28, 44, 30, 42, 26, 46, 34,
] as const;
const ACCENT_BAR_STAGE_HEIGHT = 56;
const ACCENT_BAR_MAX_HEIGHT = 54;
const SURFACE_DEFAULT_SPLIT_WIDTH = 440;
const SURFACE_CELL_MIN_WIDTH = 86;
const SURFACE_CELL_PAD_X = SPACE[1] + 2;

export interface SurfacePickerLayout {
  columns: 1 | 2 | 3;
  gridWidth: number;
  minPreviewWidth: number;
  previewRailWidth: number;
}

/**
 * Estimates the single-line pixel width needed for a Surface theme chip in `FONT_SANS`
 * (Helix Mono for Latin/digits + YaHei/PingFang for CJK), including padding and optional custom dot.
 */
export function estimateSurfaceChipWidth(
  name: string,
  fontSize: number,
  hasIndicatorDot: boolean,
): number {
  let textW = 0;
  for (const ch of name) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x20) {
      textW += fontSize * 0.45;
    } else if (cp >= 0x2e80 || (cp >= 0x1100 && cp <= 0x11ff)) {
      textW += fontSize * 1.05;
    } else {
      textW += fontSize * 0.61;
    }
  }
  const dotW = hasIndicatorDot ? 9 : 0;
  return Math.ceil(textW + SURFACE_CELL_PAD_X * 2 + dotW + 3);
}

/**
 * Computes an adaptive left-grid + right-preview split for the Surface Theme picker so every
 * built-in and external theme name displays completely without ellipsis truncation across
 * `zh`/`en`, fontSizeDelta (`+0..+8`), and pane widths while preserving a comfortable live preview.
 */
export function computeSurfacePickerLayout(params: {
  splitWidth: number;
  items: readonly { name: string; hasDot?: boolean }[];
  fontSize: number;
}): SurfacePickerLayout {
  const splitW =
    Number.isFinite(params.splitWidth) && params.splitWidth > 0
      ? Math.round(params.splitWidth)
      : SURFACE_DEFAULT_SPLIT_WIDTH;
  const splitGap = SPACE[3];
  const cellGap = SPACE[1];
  const minPreviewWidth =
    splitW >= 460 ? 152 : splitW >= 380 ? 124 : Math.max(104, Math.round(splitW * 0.34));
  const previewRailWidth = minPreviewWidth >= 140 ? 42 : minPreviewWidth >= 120 ? 36 : 30;
  const maxGridW = Math.max(96, splitW - splitGap - minPreviewWidth);

  let neededCellW = SURFACE_CELL_MIN_WIDTH;
  for (const item of params.items) {
    const w = estimateSurfaceChipWidth(item.name, params.fontSize, Boolean(item.hasDot));
    if (w > neededCellW) neededCellW = w;
  }

  let columns: 1 | 2 | 3 = 1;
  if (3 * neededCellW + 2 * cellGap <= maxGridW) {
    columns = 3;
  } else if (2 * neededCellW + cellGap <= maxGridW) {
    columns = 2;
  }

  const desiredGridW = columns * neededCellW + (columns - 1) * cellGap;
  // Quantize to 4px grid so minor pane resizing never causes jittery micro-reflows.
  const floorGridW = Math.min(maxGridW, Math.round(splitW * (columns === 3 ? 0.62 : columns === 2 ? 0.56 : 0.52)));
  const rawGridW = Math.min(maxGridW, Math.max(desiredGridW, floorGridW));
  const gridWidth = Math.max(96, Math.min(maxGridW, Math.ceil(rawGridW / SPACE[1]) * SPACE[1]));

  return {
    columns,
    gridWidth,
    minPreviewWidth,
    previewRailWidth,
  };
}

/**
 * Deterministic organic staggered column height (px) for the Accent Color bar picker.
 * Built-in slots follow a curated architectural rhythm; extra custom accents hash deterministically.
 */
export function resolveAccentBarHeight(id: string, index: number): number {
  if (index >= 0 && index < ACCENT_ORGANIC_BAR_HEIGHTS.length) {
    return ACCENT_ORGANIC_BAR_HEIGHTS[index]!;
  }
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const pool = [26, 30, 34, 38, 42, 46] as const;
  return pool[Math.abs(hash) % pool.length]!;
}

function chunkItems<T>(items: readonly T[], cols: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += cols) {
    rows.push(items.slice(i, i + cols));
  }
  return rows;
}

export interface SettingsPaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onSetTheme: (mode: ThemeMode) => void;
  /** Right-panel plugin manager (Settings → 插件); omitted in isolated tests. */
  pluginManager?: PluginManager;
}

export function SettingsPane(props: SettingsPaneProps) {
  const { store } = props;
  // Tab selection lives in the store (single source of truth shared with openBotSettings).
  // SlidingTabs glides the underline and slides the body (translateX only); the commit that
  // inserts a tab's body already paints it at its start offset, so there is no 1 -> 0 -> 1 flicker.
  // R-4 & R-5: Freeze-box keep-alive for all visited settings sub-tabs + static-first pill indicator
  // (1-commit cold mount, 1-commit hot tab switch with 0 RPC / 0 remount / preserved scroll & drawers).
  const settingsTabs = createSlidingTabs({
    tabs: () => SETTINGS_TABS,
    active: () => store.settingsTab(),
    onChange: (id) => store.settingsTab.set(id),
    // C-050 / C-158: On macOS shrink visited settings sub-tab TTL to 2500ms so hidden CoreAnimation
    // layer trees don't stack up across sub-tabs; Windows keeps the default 15s TTL.
    ttlKeepAliveIds: SETTINGS_TABS.map((tab) => tab.id),
    keepAliveTtlMs: platform.os === "macos" ? 2500 : undefined,
    lazyIndicator: true,
  });

  // Providers Multi-Account Drawer State (Single-Active Mutex per CLI)
  const expandedAccountCli = signal<CliDriverId | null>(null);
  const newAcctLabel = signal("");
  const newAcctEmail = signal("");
  // Providers: per-CLI "model visibility & favorites" section (collapsed by default)
  const expandedModelsCli = signal<CliDriverId | null>(null);
  // Providers: per-CLI card collapse/expand state (all collapsed by default; click header to expand smoothly)
  const expandedProviders = signal<Partial<Record<CliDriverId, boolean>>>({});
  const toggleProviderCard = (id: CliDriverId) => {
    expandedProviders.update((cur) => ({ ...cur, [id]: !cur[id] }));
  };

  const queryLocalUsage = (id: CliDriverId) => {
    if (id !== "claude" && id !== "codex" && id !== "antigravity") return;
    store.refreshLocalUsage(id, true);
  };

  const newCopyFile = signal("");

  // User display name draft: null = not editing (mirror store value), string = in-progress edit
  const userNameDraft = signal<string | null>(null);
  const hoveredSurfaceId = signal<string | null>(null);
  const hoveredPresetId = signal<TriRoleThemePresetId | null>(null);
  const themesGridExpanded = signal(false);
  // C-158: 120ms scroll-hover lock on outer Settings vertical Scroll prevents passing pointer
  // hover events from churning preview palettes & swatch state mid-scroll.
  const SETTINGS_SCROLL_HOVER_LOCK_MS = 120;
  let settingsScrollHoverLockUntil = 0;
  const markSettingsScrollActivity = () => {
    settingsScrollHoverLockUntil = Date.now() + SETTINGS_SCROLL_HOVER_LOCK_MS;
  };
  const isSettingsScrollHoverLocked = (): boolean => Date.now() < settingsScrollHoverLockUntil;

  let accentRailScrollRef: ScrollRef | null = null;
  let accentRailViewportW = 0;
  let accentRailContentW = 0;
  let accentRailScrollX = 0;
  let accentRailWheelTargetX = 0;
  let accentRailWheelTargetAt = 0;

  const handleAccentRailWheel = (e: WheelEvent) => {
    if (!accentRailScrollRef) return;
    // C-158: Only intercept genuine horizontal gestures or Shift+wheel; let normal vertical wheel
    // bubble to the outer Settings vertical Scroll without hijacking.
    const isHorizIntent =
      Math.abs(e.delta.x) > Math.abs(e.delta.y) || Boolean(e.modifiers?.shift);
    if (!isHorizIntent) return;
    const maxScrollX = Math.max(0, accentRailContentW - accentRailViewportW);
    const now = Date.now();
    const baseX = now - accentRailWheelTargetAt < 240 ? accentRailWheelTargetX : accentRailScrollX;
    const next = computeHorizontalWheelScrollTarget({
      currentX: baseX,
      maxScrollX,
      deltaX: e.delta.x,
      deltaY: e.delta.y,
      deltaMode: e.deltaMode,
    });
    if (!next) return;
    accentRailWheelTargetX = next.targetX;
    accentRailWheelTargetAt = now;
    accentRailScrollX = next.targetX;
    accentRailScrollRef.scrollTo({
      x: next.targetX,
      animated: next.animated && !isAppMotionReduced(),
    });
  };
  const commitUserName = () => {
    const draft = userNameDraft();
    if (draft === null) return;
    store.setUserName(draft);
    userNameDraft.set(null);
  };

  const addUntrackedFile = () => {
    const val = newCopyFile().trim();
    if (!val) return;
    const cur = store.settings().guardrails.copyUntrackedFiles;
    if (!cur.includes(val)) {
      store.updateGuardrails({ copyUntrackedFiles: [...cur, val] });
    }
    newCopyFile.set("");
  };

  const removeUntrackedFile = (file: string) => {
    const cur = store.settings().guardrails.copyUntrackedFiles;
    store.updateGuardrails({ copyUntrackedFiles: cur.filter((f) => f !== file) });
  };

  // Track settings-surface-split width only when crossing discrete column/width breakpoints
  // so normal pane resizing and initial mount (seeded from `lastSettingsTabsTrackWidth`) trigger
  // zero extra measurement commits.
  let lastSurfaceSplitWidth = 0;
  let lastSettingsTabsTrackWidth = 0;
  const surfaceSplitBucketWidth = signal<number>(0);
  const effectiveSurfaceSplitWidth = (): number => {
    const bucketW = surfaceSplitBucketWidth();
    if (lastSurfaceSplitWidth > 0) return lastSurfaceSplitWidth;
    if (bucketW > 0) return bucketW;
    if (lastSettingsTabsTrackWidth > 0) {
      return Math.max(200, lastSettingsTabsTrackWidth - 26);
    }
    return SURFACE_DEFAULT_SPLIT_WIDTH;
  };
  const surfacePickerItems = () =>
    store.surfaceThemes().map((s) => ({
      name: s.name,
      hasDot: s.source === "custom" || s.overridden === true,
    }));
  const surfacePickerLayout = (): SurfacePickerLayout => {
    return computeSurfacePickerLayout({
      splitWidth: effectiveSurfaceSplitWidth(),
      items: surfacePickerItems(),
      fontSize: fs(11.5),
    });
  };
  const syncSurfaceSplitWidth = (w: number) => {
    if (w <= 0) return;
    const prevEffectiveW = untracked(effectiveSurfaceSplitWidth);
    lastSurfaceSplitWidth = w;
    const items = untracked(surfacePickerItems);
    const fontSize = untracked(() => fs(11.5));
    const prev = computeSurfacePickerLayout({ splitWidth: prevEffectiveW, items, fontSize });
    const next = computeSurfacePickerLayout({ splitWidth: w, items, fontSize });
    if (
      prev.columns !== next.columns ||
      prev.previewRailWidth !== next.previewRailWidth ||
      Math.abs(prev.gridWidth - next.gridWidth) > SPACE[1]
    ) {
      surfaceSplitBucketWidth.set(w);
    }
  };

  // Track whether settings-tabs-track has enough width for 8 uniform equal-width tabs;
  // flips only across the narrow-pane threshold so resizing normal widths triggers 0 extra commits.
  const settingsTabsFitUniform = signal(true);
  const settingsTabMinWidth = () => {
    const isZh = store.locale() === "zh";
    // zh: 8 tabs at 11pt fit "远程联机" (4 CJK chars = 44px) + 2×2px padding (48px threshold -> 8×48+2 = 386px <= 457px at 1440w);
    // en: 8 tabs at 10pt fit "Workspace" + 2×1px padding (44px threshold -> 8×44+2 = 354px <= 457px at 1440w)
    const minContent = isZh ? 4 * fs(11) : 4.0 * fs(10);
    return Math.ceil((minContent + (isZh ? 4 : 2)) / SPACE[1]) * SPACE[1];
  };
  const syncSettingsTabsFit = (w: number) => {
    if (w <= 0) return;
    lastSettingsTabsTrackWidth = w;
    const fits = w >= SETTINGS_TABS.length * settingsTabMinWidth() + 2;
    if (fits !== untracked(settingsTabsFitUniform)) {
      settingsTabsFitUniform.set(fits);
    }
  };

  return (
    <View
      testID="right-settings-pane"
      style={{
        flex: 1,
        minHeight: 0,
        flexDirection: "column",
        backgroundColor: "transparent",
      }}
    >
      {/* Clean Zero-Padding Segmented Sub-Tab Bar (flush full-height gliding thumb) */}
      <View
        style={{
          paddingHorizontal: LAYOUT_SPACE.paneHeaderPadX,
          paddingTop: SPACE[1],
          paddingBottom: SPACE[2],
          flexShrink: 0,
        }}
      >
        <View
          testID="settings-tabs-track"
          onLayout={(e) => {
            syncSettingsTabsFit(Math.round(e.bounds.size.width));
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            padding: 0,
            backgroundColor:
              props.palette().mode === "light"
                ? props.palette().bgSurface
                : props.palette().bgInput,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
            borderRadius: segmentedTrackRadius(props.palette()),
          }}
        >
          <SlidingTabStrip
            controller={settingsTabs}
            variant="pill"
            testID="settings-tabs-strip"
            indicatorTestID="settings-tabs-indicator"
            indicatorColor={() => props.palette().structuralActionBg}
            indicatorStyle={{
              backgroundColor: props.palette().structuralActionBg,
              borderRadius: segmentedThumbRadius(props.palette()),
              boxShadow: shouldSuppressScrollCardShadow() ? undefined : props.palette().shadowCard,
            }}
            style={{
              flex: 1,
              minWidth: 0,
              alignItems: "stretch",
              justifyContent: "flex-start",
              gap: 0,
            }}
            itemHoverStyle={{ backgroundColor: props.palette().bgHover }}
            itemStyle={(_tab, selected) => {
              const isZh = store.locale() === "zh";
              const minTabW = settingsTabMinWidth();
              // Always subscribe to settingsTabsFitUniform so crossing the narrow threshold re-evaluates.
              const fitSig = settingsTabsFitUniform();
              const uniformFits =
                lastSettingsTabsTrackWidth > 0
                  ? lastSettingsTabsTrackWidth >= SETTINGS_TABS.length * minTabW + 2
                  : fitSig;
              return {
                // Stretch full-width in BOTH zh & en: equal 1/N split when wide enough;
                // smoothly relax to proportional full-width (flexGrow: 1, auto basis) on very narrow panes so no label clips.
                ...(uniformFits
                  ? { flex: 1, minWidth: isZh ? minTabW : 0 }
                  : { flexGrow: 1, flexShrink: 1, minWidth: 0 }),
                alignItems: "center",
                justifyContent: "center",
                paddingHorizontal: isZh ? 2 : 1,
                paddingVertical: 6,
                borderRadius: segmentedThumbRadius(props.palette()),
                backgroundColor:
                  selected && settingsTabs.indicator() === null
                    ? props.palette().structuralActionBg
                    : "transparent",
                boxShadow:
                  selected && settingsTabs.indicator() === null && !shouldSuppressScrollCardShadow()
                    ? props.palette().shadowCard
                    : undefined,
              };
            }}
            renderTab={(tab, selected) => {
              const hasUpdateDot = () => {
                const id = tab().id;
                if (id === "fastsh") return store.hasToolsUpdateAvailable();
                if (id === "providers") return store.hasAnyCliUpdateAvailable();
                if (id === "plugins") return (props.pluginManager?.availableUpdateCount() ?? 0) > 0;
                if (id === "about") {
                  const u = store.updateStatus();
                  return Boolean(u?.supported && u?.available);
                }
                return false;
              };
              return (
                <View style={{ position: "relative", alignSelf: "center" }}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: store.locale() === "zh" ? fs(11) : fs(10),
                      fontWeight: "500",
                      color: selected()
                        ? props.palette().structuralActionFg
                        : props.palette().textMuted,
                      ...segmentedLabelColorTransition(isAppMotionReduced()),
                      numberOfLines: 1,
                    }}
                  >
                    {t(store.locale(), tab().labelKey)}
                  </Text>
                  <If when={hasUpdateDot()}>
                    <View
                      testID={`settings-tab-update-dot-${tab().id}`}
                      style={{
                        position: "absolute",
                        top: -1,
                        right: -6,
                        width: 5,
                        height: 5,
                        borderRadius: props.palette().radius.pill,
                        backgroundColor: selected()
                          ? props.palette().structuralActionFg
                          : props.palette().accent,
                        pointerEvents: "none",
                      }}
                    />
                  </If>
                </View>
              );
            }}
          />
        </View>
      </View>

      {/* Settings Body (Quiet Surfaces — ZERO Left Accent Bars): one Scroll per tab slot, sliding with the pill */}
      <SlidingTabContent
        controller={settingsTabs}
        slotBackgroundColor={() => props.palette().bgFloatingPane}
        testID="settings-tab-body"
        slotTestID={(id) => `settings-tab-slot-${id}`}
        renderContent={(slotTab) =>
          slotTab === "orchestration" ? (
            <View
              testID="settings-tab-scroll-orchestration"
              style={{
                flex: 1,
                minHeight: 0,
                paddingHorizontal: LAYOUT_SPACE.paneHeaderPadX,
                paddingTop: SPACE[2],
              }}
            >
              <SettingsOrchestrationTab store={store} palette={props.palette} />
            </View>
          ) : (
      <Scroll {...glideScroll()}
        testID={`settings-tab-scroll-${slotTab}`}
        onScroll={markSettingsScrollActivity}
        style={{ flex: 1 }}
        contentStyle={{
          paddingHorizontal: LAYOUT_SPACE.paneHeaderPadX,
          paddingTop: SPACE[2],
          paddingBottom: LAYOUT_SPACE.paneScrollPad,
          gap: LAYOUT_SPACE.paneSectionGap,
        }}
      >
        {/* =============================================================
            TAB 1: PROVIDERS (Claude Code & Antigravity primary first)
            ============================================================= */}
        {slotTab === "providers" ? (
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text
                  testID="settings-providers-title"
                  style={{ fontFamily: FONT_SANS, fontSize: fs(14), fontWeight: "700", color: props.palette().textPrimary }}
                >
                  {t(store.locale(), "settings.providersTitle")}
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <View
                  role="button"
                  testID="settings-check-cli-updates"
                  disabled={store.cliUpdatesChecking()}
                  onPress={() => void store.checkCliUpdates({ force: true })}
                  hoverStyle={store.cliUpdatesChecking() ? undefined : { backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 5,
                    height: 26,
                    paddingHorizontal: 9,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().bgSurface,
                    cursor: store.cliUpdatesChecking() ? "default" : "pointer",
                  }}
                >
                  <SolarIcon name="arrow-up" size={12} color={props.palette().textSecondary} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      lineHeight: lh(16),
                      color: store.cliUpdatesChecking()
                        ? props.palette().textMuted
                        : props.palette().textPrimary,
                      numberOfLines: 1,
                    }}
                  >
                    {store.cliUpdatesChecking()
                      ? t(store.locale(), "settings.providersCheckingUpdates")
                      : t(store.locale(), "settings.providersCheckUpdates")}
                  </Text>
                </View>
                <View
                  role="button"
                  testID="settings-refresh-cli"
                  onPress={() => store.refreshCliProviders()}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 5,
                    height: 26,
                    paddingHorizontal: 9,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().bgSurface,
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      lineHeight: lh(16),
                      color: props.palette().textPrimary,
                      numberOfLines: 1,
                    }}
                  >
                    {t(store.locale(), "settings.providersDetectCli")}
                  </Text>
                </View>
              </View>
            </View>

            {/* Honest empty-state notice when no CLI is installed yet */}
            <ProvidersEmptyBanner store={store} palette={props.palette} />

            {/* New-project default model (standard ModelPicker; only lists enabled providers) */}
            <View
              testID="settings-new-bot-default-box"
              style={{
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.md,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: SPACE[2],
                minHeight: 36,
                paddingHorizontal: SPACE[3],
                paddingVertical: SPACE[1],
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  lineHeight: lh(16),
                  fontWeight: "700",
                  color: props.palette().textPrimary,
                  flexShrink: 0,
                }}
              >
                {t(store.locale(), "settings.modelsProjectCaptain")}
              </Text>
              <CompactModelPickerTrigger
                store={store}
                palette={props.palette}
                testID="settings-new-bot-default-toggle"
                idPrefix="default-captain-model"
                summaryTestID="settings-default-captain-model-summary"
                panelTestID="settings-new-bot-default-picker"
                showContext
                hideContext={false}
                hideFast={false}
                closeOnModelSelect={false}
                selection={() => store.settings().defaultCaptainModel}
                onSelect={(sel) => store.updateDefaultCaptainModel(sel)}
              />
            </View>

            <Each of={sortCliProvidersAlpha(store.settings().providers)} key={(p) => p.id}>
              {(provAccessor) => {
                const prov = () => provAccessor();
                const isDefault = () => store.settings().defaultGlobalCli === prov().id;
                const isCollapsed = () => !expandedProviders()[prov().id];
                const cliUpdate = () => store.cliUpdates()[prov().id] ?? null;
                const isIgnoredUpdate = () => {
                  const u = cliUpdate();
                  return Boolean(
                    u?.updateAvailable &&
                      isCliUpdateVersionIgnored(
                        prov().id,
                        u.latestVersion,
                        store.settings().ignoredCliUpdateVersions,
                      ),
                  );
                };
                const hasActionableUpdate = () => {
                  const u = cliUpdate();
                  return Boolean(
                    prov().enabled &&
                      u?.updateAvailable &&
                      !isIgnoredUpdate() &&
                      u.status !== "queued_idle" &&
                      u.status !== "updating" &&
                      u.status !== "updated",
                  );
                };
                return (
                  <View
                    testID={`provider-card-${prov().id}`}
                    style={settingsCollapsibleCardStyle(props.palette())}
                  >
                    <View
                      testID={`provider-card-header-${prov().id}`}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        minHeight: 28,
                        gap: 8,
                      }}
                    >
                      <View
                        role="button"
                        testID={`provider-card-toggle-${prov().id}`}
                        accessibilityState={{ expanded: !isCollapsed() }}
                        onPress={() => toggleProviderCard(prov().id)}
                        hoverStyle={{ opacity: 0.88 }}
                        style={{
                          backgroundColor: "transparent",
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          flex: 1,
                          minWidth: 0,
                          minHeight: 24,
                          cursor: "pointer",
                        }}
                      >
                        <ProviderLogo id={prov().id} size={18} />
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(12.5),
                            lineHeight: lh(16),
                            fontWeight: "700",
                            color: prov().enabled ? props.palette().textPrimary : props.palette().textMuted,
                            numberOfLines: 1,
                            flexShrink: 0,
                          }}
                        >
                          {prov().name}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10.5),
                            lineHeight: lh(15),
                            color: props.palette().textFaint,
                            numberOfLines: 1,
                            flexShrink: 1,
                            minWidth: 0,
                          }}
                        >
                          {formatProviderVersionLabel(prov().version, store.locale())} · {prov().protocol}
                        </Text>
                        <If when={isDefault()}>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10.5),
                              lineHeight: lh(15),
                              fontWeight: "700",
                              color: props.palette().greenText,
                              numberOfLines: 1,
                              flexShrink: 0,
                            }}
                          >
                            {t(store.locale(), "settings.providersDefaultBadge")}
                          </Text>
                        </If>
                      </View>

                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        <If when={prov().enabled && cliUpdate()?.status === "queued_idle"}>
                          <View
                            testID={`provider-update-badge-${prov().id}`}
                            style={statusBadgeBoxStyle(props.palette(), "warn", { compact: true })}
                          >
                            <Text style={statusBadgeTextStyle(props.palette(), "warn", { mono: true, compact: true })}>
                              {t(store.locale(), "settings.providersUpdateQueuedIdle")}
                            </Text>
                          </View>
                        </If>
                        <If when={prov().enabled && cliUpdate()?.status === "updating"}>
                          <View
                            testID={`provider-update-badge-${prov().id}`}
                            style={statusBadgeBoxStyle(props.palette(), "accent", { compact: true })}
                          >
                            <Text style={statusBadgeTextStyle(props.palette(), "accent", { mono: true, compact: true })}>
                              {t(store.locale(), "settings.providersUpdateUpdating")}
                            </Text>
                          </View>
                        </If>
                        <If when={prov().enabled && cliUpdate()?.status === "updated"}>
                          <View
                            testID={`provider-update-badge-${prov().id}`}
                            style={statusBadgeBoxStyle(props.palette(), "success", { compact: true })}
                          >
                            <Text style={statusBadgeTextStyle(props.palette(), "success", { mono: true, compact: true })}>
                              {t(store.locale(), "settings.providersUpdateUpdated")}
                            </Text>
                          </View>
                        </If>
                        <If when={hasActionableUpdate()}>
                          <BreathingUpdateArrow
                            testID={`provider-update-arrow-${prov().id}`}
                            label={() => cliUpdateAvailableLabel(store.locale(), cliUpdate()!, prov().version)}
                            palette={props.palette}
                            onPress={() => void store.updateCli(prov().id)}
                          />
                        </If>
                        <If when={!isDefault() && prov().enabled}>
                          <View
                            role="button"
                            testID={`provider-set-default-${prov().id}`}
                            onPress={() => store.setDefaultGlobalCli(prov().id)}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "center",
                              height: 22,
                              backgroundColor: "transparent",
                              borderRadius: props.palette().radius.sm,
                              paddingHorizontal: 6,
                              cursor: "pointer",
                            }}
                          >
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), color: props.palette().accentText, numberOfLines: 1 }}>
                              {t(store.locale(), "settings.providersSetDefault")}
                            </Text>
                          </View>
                        </If>
                        <SegmentedControl<"on" | "off">
                          testID={`provider-toggle-${prov().id}`}
                          mono
                          value={() => (prov().enabled ? "on" : "off")}
                          onChange={(v) => {
                            const next = v === "on";
                            if (next !== prov().enabled) {
                              store.updateProvider(prov().id, { enabled: next });
                            }
                          }}
                          palette={props.palette}
                          options={() => [
                            {
                              id: "on" as const,
                              label: t(store.locale(), "settings.providersToggleOn"),
                              testID: `provider-toggle-${prov().id}-on`,
                            },
                            {
                              id: "off" as const,
                              label: t(store.locale(), "settings.providersToggleOff"),
                              testID: `provider-toggle-${prov().id}-off`,
                            },
                          ]}
                        />
                        <SettingsExpandChevron
                          testID={`provider-card-expand-${prov().id}`}
                          expanded={() => !isCollapsed()}
                          onPress={() => toggleProviderCard(prov().id)}
                          palette={props.palette}
                        />
                      </View>
                    </View>

                    <LazyCollapsible
                      open={() => !isCollapsed()}
                      reveal={() => !isAppMotionReduced()}
                      testID={`provider-card-reveal-${prov().id}`}
                      content={() => (
                      <View
                        testID={`provider-card-body-${prov().id}`}
                        style={{
                          ...settingsCollapsibleBodyStyle(props.palette()),
                          gap: 8,
                        }}
                      >
                        <ProviderInstallBox store={store} palette={props.palette} provider={prov} />
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted, numberOfLines: 1 }}>
                          {prov().binaryPath}
                        </Text>

                    {/* Local CLI Version Check & Idle Auto-Update Section (disabled CLIs never show update prompts/buttons) */}
                    <If when={prov().enabled}>
                    {(() => {
                      const upd = () => cliUpdate();
                      const isBusyUpdate = () =>
                        upd()?.status === "queued_idle" || upd()?.status === "updating";
                      const ignoredThisVersion = () => isIgnoredUpdate();
                      const actionableUpdate = () => hasActionableUpdate();
                      const statusText = () => {
                        const u = upd();
                        const loc = store.locale();
                        if (!u) return t(loc, "settings.providersUpdateNotChecked");
                        if (u.status === "queued_idle") return t(loc, "settings.providersUpdateQueuedIdle");
                        if (u.status === "updating") return t(loc, "settings.providersUpdateUpdating");
                        if (u.status === "updated") {
                          const v = formatCliVersion(u.installedVersion || u.latestVersion);
                          return v
                            ? `${t(loc, "settings.providersUpdateUpdated")} (${v})`
                            : t(loc, "settings.providersUpdateUpdated");
                        }
                        if (u.status === "checking") return t(loc, "settings.providersCheckingUpdates");
                        if (u.status === "error") return t(loc, "settings.providersUpdateError");
                        if (u.updateAvailable && ignoredThisVersion()) {
                          const v = formatCliVersion(u.latestVersion) || (u.latestVersion ?? "");
                          return t(loc, "settings.providersUpdateIgnored", { version: v });
                        }
                        if (u.updateAvailable) return cliUpdateAvailableLabel(loc, u, prov().version);
                        if (u.checkedAt !== null) return t(loc, "settings.providersUpdateUpToDate");
                        return t(loc, "settings.providersUpdateNotChecked");
                      };
                      const statusColor = () => {
                        const u = upd();
                        const p = props.palette();
                        if (!u) return p.textMuted;
                        if (u.status === "queued_idle") return p.amberText;
                        if (u.status === "updating" || actionableUpdate()) return p.accentText;
                        if (u.status === "updated") return p.greenText;
                        if (u.status === "error") return p.redText;
                        if (u.updateAvailable && ignoredThisVersion()) return p.textMuted;
                        if (u.checkedAt !== null) return p.greenText;
                        return p.textMuted;
                      };
                      return (
                        <View
                          testID={`provider-update-box-${prov().id}`}
                          style={{
                            backgroundColor: props.palette().bgHeader,
                            borderRadius: props.palette().radius.sm,
                            paddingHorizontal: 10,
                            paddingVertical: 8,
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
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: props.palette().textMuted }}>
                                {t(store.locale(), "settings.providersUpdateTitle")}
                              </Text>
                              <Text
                                testID={`provider-update-status-${prov().id}`}
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                  fontWeight: actionableUpdate() || upd()?.status === "error" ? "700" : "400",
                                  color: statusColor(),
                                  numberOfLines: 1,
                                  flexShrink: 1,
                                }}
                              >
                                {statusText()}
                              </Text>
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                              <View
                                role="button"
                                testID={`provider-check-update-btn-${prov().id}`}
                                disabled={isBusyUpdate()}
                                onPress={() => void store.checkCliUpdates({ cli: prov().id, force: true })}
                                hoverStyle={isBusyUpdate() ? undefined : { backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  height: 22,
                                  paddingHorizontal: 7,
                                  borderRadius: props.palette().radius.sm,
                                  backgroundColor: props.palette().bgSurface,
                                  cursor: isBusyUpdate() ? "default" : "pointer",
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(11),
                                    lineHeight: lh(14),
                                    color: isBusyUpdate()
                                      ? props.palette().textFaint
                                      : props.palette().textSecondary,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {t(store.locale(), "settings.providersUpdateCheckOne")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`provider-idle-update-btn-${prov().id}`}
                                disabled={isBusyUpdate()}
                                onPress={() => void store.updateCli(prov().id)}
                                hoverStyle={
                                  isBusyUpdate()
                                    ? undefined
                                    : actionableUpdate()
                                      ? { opacity: 0.9 }
                                      : { backgroundColor: props.palette().bgHover }
                                }
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  height: 22,
                                  paddingHorizontal: 7,
                                  borderRadius: props.palette().radius.sm,
                                  backgroundColor:
                                    !isBusyUpdate() && actionableUpdate()
                                      ? props.palette().accent
                                      : props.palette().bgSurface,
                                  cursor: isBusyUpdate() ? "default" : "pointer",
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(11),
                                    lineHeight: lh(14),
                                    fontWeight: !isBusyUpdate() && actionableUpdate() ? "700" : "400",
                                    color: isBusyUpdate()
                                      ? props.palette().textMuted
                                      : actionableUpdate()
                                        ? props.palette().accentFg
                                        : props.palette().textPrimary,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {upd()?.status === "queued_idle"
                                    ? t(store.locale(), "settings.providersUpdateQueuedIdle")
                                    : upd()?.status === "updating"
                                      ? t(store.locale(), "settings.providersUpdateUpdating")
                                      : t(store.locale(), "settings.providersUpdateIdleBtn")}
                                </Text>
                              </View>
                            </View>
                          </View>

                          <If when={actionableUpdate()}>
                            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                              <View
                                role="button"
                                testID={`provider-update-badge-${prov().id}`}
                                onPress={() => void store.updateCli(prov().id)}
                                hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
                                style={{
                                  ...structuralActionButtonStyle(props.palette(), {
                                    compact: true,
                                    paddingHorizontal: 9,
                                    paddingVertical: 3,
                                  }),
                                  alignSelf: "flex-start",
                                }}
                              >
                                <SolarIcon name="arrow-up" size={11} color={props.palette().structuralActionFg} />
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(11),
                                    fontWeight: "700",
                                    color: props.palette().structuralActionFg,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {cliUpdateAvailableLabel(store.locale(), upd()!, prov().version)}
                                </Text>
                              </View>
                              <If when={Boolean(upd()?.latestVersion)}>
                                <View
                                  role="button"
                                  testID={`provider-ignore-update-btn-${prov().id}`}
                                  onPress={() => {
                                    const ver = upd()?.latestVersion;
                                    if (ver) store.ignoreCliUpdateVersion(prov().id, ver);
                                  }}
                                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                  style={{
                                    ...HOVER_TRANSITION,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    height: 22,
                                    paddingHorizontal: 8,
                                    borderRadius: props.palette().radius.sm,
                                    backgroundColor: props.palette().bgSurface,
                                    borderWidth: 1,
                                    borderColor: props.palette().lineSubtle,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11),
                                      lineHeight: lh(14),
                                      color: props.palette().textSecondary,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {t(store.locale(), "settings.providersUpdateIgnore")}
                                  </Text>
                                </View>
                              </If>
                            </View>
                          </If>

                          <If
                            when={
                              ignoredThisVersion() &&
                              upd()?.status !== "queued_idle" &&
                              upd()?.status !== "updating" &&
                              upd()?.status !== "updated"
                            }
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                              <View
                                role="button"
                                testID={`provider-unignore-update-btn-${prov().id}`}
                                onPress={() => store.unignoreCliUpdateVersion(prov().id)}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  height: 22,
                                  paddingHorizontal: 8,
                                  borderRadius: props.palette().radius.sm,
                                  backgroundColor: props.palette().bgSurface,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  cursor: "pointer",
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(11),
                                    lineHeight: lh(14),
                                    color: props.palette().textSecondary,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {t(store.locale(), "settings.providersUpdateUnignore")}
                                </Text>
                              </View>
                            </View>
                          </If>

                          <If when={Boolean(upd()?.updateCommand)}>
                            <Text
                              testID={`provider-update-cmd-${prov().id}`}
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(11),
                                color: props.palette().textMuted,
                                numberOfLines: 1,
                              }}
                            >
                              {t(store.locale(), "settings.providersUpdateCmdLabel")}: {upd()?.updateCommand}
                            </Text>
                          </If>

                          <If when={Boolean(upd()?.error)}>
                            <View
                              testID={`provider-update-error-${prov().id}`}
                              style={{
                                backgroundColor: props.palette().redTint,
                                borderRadius: props.palette().radius.sm,
                                paddingHorizontal: 7,
                                paddingVertical: 4,
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                  color: props.palette().redText,
                                }}
                              >
                                {upd()?.error}
                              </Text>
                            </View>
                          </If>
                        </View>
                      );
                    })()}
                    </If>

                    {/* Clean No-Underline Extra Args Field */}
                    <View
                      style={{
                        backgroundColor: props.palette().bgInput,
                        borderWidth: 1,
                        borderColor: props.palette().lineSubtle,
                        borderRadius: props.palette().radius.sm,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                      }}
                    >
                      <Input
                        value={prov().extraArgs}
                        placeholder={t(store.locale(), "settings.providersExtraArgsPlaceholder")}
                        onChange={(e) =>
                          store.updateProvider(prov().id, { extraArgs: e.value })
                        }
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(12),
                          color: props.palette().textPrimary,
                          placeholderColor: props.palette().textFaint,
                          minHeight: 18,
                          backgroundColor: "transparent",
                          borderWidth: 0,
                        }}
                      />
                    </View>

                    {/* Compact Local CLI Account & Single-Active Mutex Multi-Account Section */}
                    {(() => {
                      const activeAccount = () => prov().accounts.find((a) => a.active) ?? null;
                      const isExpanded = () => expandedAccountCli() === prov().id;
                      return (
                        <View
                          testID={`provider-account-box-${prov().id}`}
                          style={{
                            backgroundColor: props.palette().bgHeader,
                            borderRadius: props.palette().radius.sm,
                            paddingHorizontal: 10,
                            paddingVertical: 8,
                            gap: 7,
                          }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 6,
                              flexWrap: "wrap",
                            }}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                              <View
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: props.palette().radius.pill,
                                  backgroundColor: activeAccount()
                                    ? props.palette().green
                                    : props.palette().textFaint,
                                }}
                              />
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                  fontWeight: "700",
                                  color: props.palette().textMuted,
                                }}
                              >
                                {t(store.locale(), "settings.accountTitle")}
                              </Text>
                              <If
                                when={activeAccount()}
                                else={
                                  <If when={resolveCliAccountView(prov())?.state === "signedOut"}>
                                    <Text
                                      testID={`provider-account-status-${prov().id}`}
                                      style={{
                                        fontFamily: FONT_MONO,
                                        fontSize: fs(11),
                                        color: props.palette().textFaint,
                                      }}
                                    >
                                      {t(store.locale(), "settings.accountSignedOut")}
                                    </Text>
                                  </If>
                                }
                              >
                                {(acc) => (
                                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", rowGap: 3, columnGap: 5, flex: 1, minWidth: 0 }}>
                                    <If when={acc().email.trim()}>
                                      <Text
                                        testID={`provider-account-status-${prov().id}`}
                                        style={{
                                          fontFamily: FONT_MONO,
                                          fontSize: fs(11),
                                          fontWeight: "600",
                                          color: props.palette().textPrimary,
                                          numberOfLines: 1,
                                          flexShrink: 1,
                                        }}
                                      >
                                        {acc().email}
                                      </Text>
                                    </If>
                                    <If when={acc().plan.trim()}>
                                      {(tier) => (
                                        <CliTierTag
                                          label={tier}
                                          palette={props.palette}
                                          testID={`provider-account-tier-${prov().id}`}
                                        />
                                      )}
                                    </If>
                                    <Text
                                      style={{
                                        fontFamily: FONT_MONO,
                                        fontSize: fs(11),
                                        fontWeight: "700",
                                        color: props.palette().greenText,
                                      }}
                                    >
                                      {t(store.locale(), "settings.accountActiveBadge")}
                                    </Text>
                                  </View>
                                )}
                              </If>
                            </View>

                            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                              <If
                                when={activeAccount()}
                                else={
                                  <View
                                    role="button"
                                    testID={`provider-login-btn-${prov().id}`}
                                    onPress={() => store.loginCliAccount(prov().id)}
                                    hoverStyle={{ opacity: 0.9 }}
                                    style={{
                                      paddingHorizontal: 7,
                                      paddingVertical: 3,
                                      borderRadius: props.palette().radius.sm,
                                      backgroundColor: props.palette().accent,
                                      cursor: "pointer",
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontFamily: FONT_MONO,
                                        fontSize: fs(11),
                                        fontWeight: "700",
                                        color: props.palette().accentFg,
                                      }}
                                    >
                                      {t(store.locale(), "settings.accountLoginBtn")}
                                    </Text>
                                  </View>
                                }
                              >
                                <View
                                  role="button"
                                  testID={`provider-logout-btn-${prov().id}`}
                                  onPress={() => store.logoutCliAccount(prov().id)}
                                  hoverStyle={{ backgroundColor: props.palette().redTint }}
                                  style={{
                                    paddingHorizontal: 7,
                                    paddingVertical: 3,
                                    borderRadius: props.palette().radius.sm,
                                    backgroundColor: props.palette().bgSurface,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(11),
                                      color: props.palette().redText,
                                    }}
                                  >
                                    {t(store.locale(), "settings.accountLogoutBtn")}
                                  </Text>
                                </View>
                              </If>

                              <View
                                role="button"
                                testID={`provider-accounts-toggle-${prov().id}`}
                                accessibilityState={{ expanded: isExpanded() }}
                                onPress={() => {
                                  expandedAccountCli.update((cur) =>
                                    cur === prov().id ? null : prov().id,
                                  );
                                  newAcctLabel.set("");
                                  newAcctEmail.set("");
                                }}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 3,
                                  paddingHorizontal: 7,
                                  paddingVertical: 3,
                                  borderRadius: props.palette().radius.sm,
                                  backgroundColor: isExpanded()
                                    ? props.palette().bgActive
                                    : props.palette().bgSurface,
                                  cursor: "pointer",
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(11),
                                    color: props.palette().textSecondary,
                                  }}
                                >
                                  {t(store.locale(), "settings.accountSlotsToggle", {
                                    count: prov().accounts.length,
                                  })}
                                </Text>
                              </View>
                            </View>
                          </View>

                          {/* Expanded Single-Active Mutex Multi-Account Drawer */}
                          <LazyCollapsible
                            open={isExpanded}
                            reveal={() => !isAppMotionReduced()}
                            content={() => (
                            <View
                              testID={`provider-accounts-drawer-${prov().id}`}
                              style={{
                                borderTopWidth: 1,
                                borderTopColor: props.palette().lineSubtle,
                                marginTop: 7,
                                paddingTop: 7,
                                gap: 6,
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                  color: props.palette().textMuted,
                                  numberOfLines: 1,
                                }}
                              >
                                {t(store.locale(), "settings.accountMutexHint")}
                              </Text>

                              <If when={prov().id === "antigravity"}>
                                <View
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 6,
                                    backgroundColor: props.palette().bgSurface,
                                    borderRadius: props.palette().radius.sm,
                                    paddingHorizontal: 8,
                                    paddingVertical: 5,
                                  }}
                                >
                                  <View style={{ width: 6, height: 6, borderRadius: props.palette().radius.pill, backgroundColor: props.palette().amber }} />
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(11),
                                      color: props.palette().amberText,
                                      flex: 1,
                                      minWidth: 0,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {t(store.locale(), "settings.accountAntigravityCompliance")}
                                  </Text>
                                </View>
                              </If>

                              <View style={{ gap: 4 }}>
                                <Each of={prov().accounts} key={(a) => a.id}>
                                  {(slotAccessor) => {
                                    const slot = () => slotAccessor();
                                    return (
                                      <View
                                        testID={`provider-slot-${prov().id}-${slot().id}`}
                                        style={{
                                          flexDirection: "row",
                                          alignItems: "center",
                                          justifyContent: "space-between",
                                          gap: 8,
                                          paddingHorizontal: 8,
                                          paddingVertical: 6,
                                          borderRadius: props.palette().radius.sm,
                                          backgroundColor: slot().active
                                            ? props.palette().bgActive
                                            : props.palette().bgSurface,
                                        }}
                                      >
                                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                          <View
                                            style={{
                                              width: 6,
                                              height: 6,
                                              borderRadius: props.palette().radius.pill,
                                              backgroundColor: slot().active
                                                ? props.palette().green
                                                : props.palette().lineStrong,
                                            }}
                                          />
                                          <View style={{ flex: 1, minWidth: 0 }}>
                                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                              <Text
                                                style={{
                                                  fontFamily: FONT_MONO,
                                                  fontSize: fs(11),
                                                  fontWeight: slot().active ? "700" : "400",
                                                  color: props.palette().textPrimary,
                                                }}
                                              >
                                                {slot().label}
                                              </Text>
                                              <Text
                                                style={{
                                                  fontFamily: FONT_MONO,
                                                  fontSize: fs(11),
                                                  color: props.palette().textMuted,
                                                }}
                                              >
                                                {slot().plan}
                                              </Text>
                                            </View>
                                            <Text
                                              style={{
                                                fontFamily: FONT_MONO,
                                                fontSize: fs(11),
                                                color: props.palette().textSecondary,
                                                numberOfLines: 1,
                                              }}
                                            >
                                              {slot().email}
                                            </Text>
                                          </View>
                                        </View>

                                        <If
                                          when={slot().active}
                                          else={
                                            <View
                                              role="button"
                                              testID={`provider-switch-${prov().id}-${slot().id}`}
                                              onPress={() => store.switchCliAccount(prov().id, slot().id)}
                                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                              style={{
                                                paddingHorizontal: 7,
                                                paddingVertical: 3,
                                                borderRadius: props.palette().radius.sm,
                                                backgroundColor: props.palette().bgHeader,
                                                cursor: "pointer",
                                              }}
                                            >
                                              <Text
                                                style={{
                                                  fontFamily: FONT_MONO,
                                                  fontSize: fs(11),
                                                  color: props.palette().accentText,
                                                }}
                                              >
                                                {t(store.locale(), "settings.accountSwitchBtn")}
                                              </Text>
                                            </View>
                                          }
                                        >
                                          <Text
                                            style={{
                                              fontFamily: FONT_MONO,
                                              fontSize: fs(11),
                                              fontWeight: "700",
                                              color: props.palette().greenText,
                                            }}
                                          >
                                            {t(store.locale(), "settings.accountActiveBadge")}
                                          </Text>
                                        </If>
                                      </View>
                                    );
                                  }}
                                </Each>
                              </View>

                              {/* Register New Account Slot Mini-Row */}
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 2 }}>
                                <View
                                  style={{
                                    width: 100,
                                    backgroundColor: props.palette().bgInput,
                                    borderWidth: 1,
                                    borderColor: props.palette().lineSubtle,
                                    borderRadius: props.palette().radius.sm,
                                    paddingHorizontal: 6,
                                    paddingVertical: 3,
                                  }}
                                >
                                  <Input
                                    value={newAcctLabel()}
                                    placeholder={t(store.locale(), "settings.accountAddLabelPlaceholder")}
                                    onChange={(e) => newAcctLabel.set(e.value)}
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(11),
                                      color: props.palette().textPrimary,
                                      placeholderColor: props.palette().textFaint,
                                      minHeight: 16,
                                      borderWidth: 0,
                                    }}
                                  />
                                </View>
                                <View
                                  style={{
                                    flex: 1,
                                    backgroundColor: props.palette().bgInput,
                                    borderWidth: 1,
                                    borderColor: props.palette().lineSubtle,
                                    borderRadius: props.palette().radius.sm,
                                    paddingHorizontal: 6,
                                    paddingVertical: 3,
                                  }}
                                >
                                  <Input
                                    value={newAcctEmail()}
                                    placeholder={t(store.locale(), "settings.accountAddEmailPlaceholder")}
                                    onChange={(e) => newAcctEmail.set(e.value)}
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(11),
                                      color: props.palette().textPrimary,
                                      placeholderColor: props.palette().textFaint,
                                      minHeight: 16,
                                      borderWidth: 0,
                                    }}
                                  />
                                </View>
                                <View
                                  role="button"
                                  testID={`provider-add-slot-${prov().id}`}
                                  onPress={() => {
                                    if (!newAcctEmail().trim()) return;
                                    store.addCliAccountSlot(prov().id, newAcctLabel(), newAcctEmail());
                                    newAcctLabel.set("");
                                    newAcctEmail.set("");
                                  }}
                                  hoverStyle={{ opacity: 0.9 }}
                                  style={{
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: props.palette().radius.sm,
                                    backgroundColor: props.palette().bgSurface,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
                                    {t(store.locale(), "settings.accountAddBtn")}
                                  </Text>
                                </View>
                              </View>
                            </View>
                            )}
                          />
                        </View>
                      );
                    })()}

                    {/* Safe Usage Section:
                        - Claude Code & Codex: Local offline log query (5h window + Weekly stats)
                        - Antigravity: Explicitly disable remote quota polling (anti-risk) */}
                    <If when={prov().id === "claude" || prov().id === "codex"}>
                      {() => {
                        const cliId = prov().id;
                        const u = () => store.localUsage()[cliId];
                        return (
                          <View
                            testID={`provider-usage-box-${cliId}`}
                            style={{
                              backgroundColor: props.palette().bgHeader,
                              borderRadius: props.palette().radius.sm,
                              paddingHorizontal: 10,
                              paddingVertical: 8,
                              gap: 6,
                            }}
                          >
                            <ProviderQuotaSettingsDetail
                              driver={cliId}
                              usage={u}
                              quotaDisplay={() => store.settings().quotaDisplay}
                              onToggleBucket={(bucketId, allIds) =>
                                store.toggleQuotaBucketDisplay(cliId, bucketId, allIds)
                              }
                              onSetProviderVisible={(visible) =>
                                store.setQuotaProviderDisplay(cliId, visible)
                              }
                              palette={props.palette}
                              locale={store.locale}
                              rightAction={
                                <View
                                  role="button"
                                  testID={`provider-usage-query-${cliId}`}
                                  onPress={() => queryLocalUsage(cliId)}
                                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    gap: 4,
                                    height: 22,
                                    paddingHorizontal: 7,
                                    borderRadius: props.palette().radius.sm,
                                    backgroundColor: props.palette().bgSurface,
                                    cursor: "pointer",
                                    opacity: store.usageRefreshing() ? 0.45 : 1,
                                  }}
                                >
                                  <SolarIcon name="refresh" size={10} color={props.palette().textSecondary} />
                                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), color: props.palette().accentText, numberOfLines: 1 }}>
                                    {t(store.locale(), "settings.providersUsageQuery")}
                                  </Text>
                                </View>
                              }
                            />
                          </View>
                        );
                      }}
                    </If>

                    <If when={prov().id === "antigravity"}>
                      {() => {
                        const agyQuotaOn = () => store.settings().antigravityUsageQuotaEnabled !== false;
                        const u = () => {
                          if (!agyQuotaOn()) return undefined;
                          const item = store.localUsage().antigravity;
                          return item && item.available !== false ? item : undefined;
                        };
                        return (
                          <View
                            testID="provider-usage-box-antigravity"
                            style={{
                              backgroundColor: props.palette().bgHeader,
                              borderRadius: props.palette().radius.sm,
                              paddingHorizontal: 10,
                              paddingVertical: 8,
                              gap: 6,
                            }}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted, flex: 1, minWidth: 0, numberOfLines: 1 }}>
                                {t(store.locale(), "settings.providersAntigravityNoPoll")}
                              </Text>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                                <View
                                  role="button"
                                  testID="provider-antigravity-quota-toggle"
                                  onPress={() => store.setAntigravityUsageQuotaEnabled(!agyQuotaOn())}
                                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    height: 22,
                                    paddingHorizontal: 7,
                                    borderRadius: props.palette().radius.sm,
                                    backgroundColor: agyQuotaOn()
                                      ? props.palette().bgActive
                                      : props.palette().bgSurface,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(11),
                                      lineHeight: lh(14),
                                      fontWeight: "700",
                                      color: agyQuotaOn()
                                        ? props.palette().greenText
                                        : props.palette().textMuted,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {agyQuotaOn()
                                      ? t(store.locale(), "settings.providersAntigravityQuotaEnabled")
                                      : t(store.locale(), "settings.providersAntigravityQuotaDisabled")}
                                  </Text>
                                </View>
                                <If when={agyQuotaOn()}>
                                  <View
                                    role="button"
                                    testID="provider-usage-query-antigravity"
                                    onPress={() => queryLocalUsage("antigravity")}
                                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                    style={{
                                      flexDirection: "row",
                                      alignItems: "center",
                                      justifyContent: "center",
                                      gap: 4,
                                      height: 22,
                                      paddingHorizontal: 7,
                                      borderRadius: props.palette().radius.sm,
                                      backgroundColor: props.palette().bgSurface,
                                      cursor: "pointer",
                                      opacity: store.usageRefreshing() ? 0.45 : 1,
                                    }}
                                  >
                                    <SolarIcon name="refresh" size={10} color={props.palette().textSecondary} />
                                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), color: props.palette().accentText, numberOfLines: 1 }}>
                                      {t(store.locale(), "settings.providersUsageQuery")}
                                    </Text>
                                  </View>
                                </If>
                              </View>
                            </View>

                            <If when={agyQuotaOn()}>
                              <ProviderQuotaSettingsDetail
                                driver="antigravity"
                                usage={u}
                                quotaDisplay={() => store.settings().quotaDisplay}
                                onToggleBucket={(bucketId, allIds) =>
                                  store.toggleQuotaBucketDisplay("antigravity", bucketId, allIds)
                                }
                                onSetProviderVisible={(visible) =>
                                  store.setQuotaProviderDisplay("antigravity", visible)
                                }
                                palette={props.palette}
                                locale={store.locale}
                              />
                            </If>
                          </View>
                        );
                      }}
                    </If>

                    <If when={prov().id === "opencode"}>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 6,
                          backgroundColor: props.palette().bgHeader,
                          borderRadius: props.palette().radius.sm,
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                        }}
                      >
                        <View style={{ width: 6, height: 6, borderRadius: props.palette().radius.pill, backgroundColor: props.palette().textMuted }} />
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted, flexShrink: 1, minWidth: 0, numberOfLines: 1 }}>
                          {t(store.locale(), "settings.providersOpencodeManaged")}
                        </Text>
                      </View>
                    </If>

                    {/* Model visibility / favorites / default model + thinking for this CLI
                        (moved from the retired Models tab; collapsed by default) */}
                    {(() => {
                      const isOpen = () => expandedModelsCli() === prov().id;
                      const visibleCount = () =>
                        prov().models.filter((m) => m.visibleInPicker !== false).length;
                      return (
                        <View
                          testID={`provider-models-box-${prov().id}`}
                          style={{
                            backgroundColor: props.palette().bgHeader,
                            borderRadius: props.palette().radius.sm,
                            paddingHorizontal: 10,
                            paddingVertical: 8,
                            gap: 7,
                          }}
                        >
                          <View
                            role="button"
                            testID={`provider-models-toggle-${prov().id}`}
                            accessibilityState={{ expanded: isOpen() }}
                            onPress={() => {
                              expandedModelsCli.update((cur) => (cur === prov().id ? null : prov().id));
                            }}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 6,
                              cursor: "pointer",
                            }}
                          >
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: props.palette().textMuted }}>
                              {t(store.locale(), "settings.providersModelsTitle")}
                            </Text>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textSecondary, fontVariant: ["tabular-nums"] }}>
                                {t(store.locale(), "settings.providersModelsCount", {
                                  visible: visibleCount(),
                                  total: prov().models.length,
                                })}
                              </Text>
                            </View>
                          </View>

                          <LazyCollapsible
                            open={isOpen}
                            reveal={() => !isAppMotionReduced()}
                            content={() => (
                            <View
                              testID={`provider-models-drawer-${prov().id}`}
                              style={{
                                borderTopWidth: 1,
                                borderTopColor: props.palette().lineSubtle,
                                marginTop: 7,
                                paddingTop: 7,
                                gap: 6,
                              }}
                            >
                              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                                {t(store.locale(), "settings.providersModelsHint")}
                              </Text>

                              <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                                <Each of={THINKING_OPTIONS} key={(o) => o.id}>
                                  {(o) => {
                                    const active = () => prov().defaultThinking === o().id;
                                    return (
                                      <View
                                        role="button"
                                        testID={`provider-thinking-${prov().id}-${o().id}`}
                                        onPress={() => store.updateProvider(prov().id, { defaultThinking: o().id })}
                                        style={{
                                          paddingHorizontal: 6,
                                          paddingVertical: 2,
                                          borderRadius: props.palette().radius.sm,
                                          backgroundColor: active() ? props.palette().bgActive : props.palette().bgSurface,
                                          cursor: "pointer",
                                        }}
                                      >
                                        <Text
                                          style={{
                                            fontFamily: FONT_MONO,
                                            fontSize: fs(11),
                                            fontWeight: active() ? "700" : "400",
                                            color: active() ? props.palette().textPrimary : props.palette().textMuted,
                                          }}
                                        >
                                          {t(store.locale(), o().labelKey)}
                                        </Text>
                                      </View>
                                    );
                                  }}
                                </Each>
                              </View>

                              <If
                                when={prov().models.length > 0}
                                else={
                                  <View style={{ gap: 4 }}>
                                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
                                      {t(store.locale(), "settings.providersModelsEmpty")}
                                    </Text>
                                    <If when={Boolean(prov().installHint?.trim())}>
                                      <Text
                                        testID={`provider-models-empty-hint-${prov().id}`}
                                        style={{ fontFamily: FONT_SANS, fontSize: fs(11), lineHeight: lh(15), color: props.palette().textMuted }}
                                      >
                                        {prov().installHint ?? ""}
                                      </Text>
                                    </If>
                                  </View>
                                }
                              >
                                <View style={{ gap: 3 }}>
                                  <Each of={prov().models} key={(m) => m.id}>
                                    {(m) => {
                                      const active = () => prov().defaultModelId === m().id;
                                      const visible = () => m().visibleInPicker !== false;
                                      const starred = () =>
                                        store.settings().favoriteModels.includes(`${prov().id}:${m().id}`);
                                      return (
                                        <View
                                          style={{
                                            flexDirection: "row",
                                            alignItems: "center",
                                            justifyContent: "space-between",
                                            paddingHorizontal: 8,
                                            paddingVertical: 5,
                                            borderRadius: props.palette().radius.sm,
                                            backgroundColor: active() ? props.palette().bgActive : props.palette().bgSurface,
                                            gap: 8,
                                          }}
                                        >
                                          <View
                                            role="button"
                                            testID={`model-default-${prov().id}-${m().id}`}
                                            onPress={() => store.updateProvider(prov().id, { defaultModelId: m().id })}
                                            style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0, cursor: "pointer" }}
                                          >
                                            <View
                                              style={{
                                                width: 5,
                                                height: 5,
                                                borderRadius: props.palette().radius.pill,
                                                backgroundColor: active() ? props.palette().accentBar : "transparent",
                                              }}
                                            />
                                            <Text
                                              style={{
                                                fontFamily: FONT_MONO,
                                                fontSize: fs(11),
                                                fontWeight: active() ? "700" : "400",
                                                color: active() ? props.palette().textPrimary : visible() ? props.palette().textSecondary : props.palette().textFaint,
                                                numberOfLines: 1,
                                              }}
                                            >
                                              {m().label}
                                            </Text>
                                          </View>

                                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                            <View
                                              role="button"
                                              testID={`model-fav-toggle-${prov().id}-${m().id}`}
                                              onPress={() => store.toggleFavoriteModel(prov().id, m().id)}
                                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                              style={{ padding: 3, cursor: "pointer" }}
                                            >
                                              <SolarIcon
                                                name={starred() ? "star-filled" : "star"}
                                                size={12}
                                                color={starred() ? props.palette().textPrimary : props.palette().textSecondary}
                                              />
                                            </View>
                                            <View
                                              role="button"
                                              testID={`model-vis-toggle-${prov().id}-${m().id}`}
                                              onPress={() => store.toggleModelVisibility(prov().id, m().id)}
                                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                              style={{
                                                paddingHorizontal: 7,
                                                paddingVertical: 2,
                                                borderRadius: props.palette().radius.sm,
                                                backgroundColor: visible() ? props.palette().bgHeader : props.palette().bgInput,
                                                cursor: "pointer",
                                              }}
                                            >
                                              <Text
                                                style={{
                                                  fontFamily: FONT_MONO,
                                                  fontSize: fs(11),
                                                  fontWeight: visible() ? "700" : "400",
                                                  color: visible() ? props.palette().greenText : props.palette().textMuted,
                                                }}
                                              >
                                                {visible()
                                                  ? t(store.locale(), "modelPicker.showInPicker")
                                                  : t(store.locale(), "modelPicker.hiddenInPicker")}
                                              </Text>
                                            </View>
                                          </View>
                                        </View>
                                      );
                                    }}
                                  </Each>
                                </View>
                              </If>
                            </View>
                            )}
                          />
                        </View>
                      );
                    })()}
                      </View>
                      )}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        ) : slotTab === "guardrails" ? (
          (() => {
            const chrome = () => resolveCardChrome(props.palette());
            const wsCardStyle = () => ({
              backgroundColor: chrome().cardBg,
              borderWidth: 1,
              borderColor: chrome().borderColor,
              borderRadius: chrome().radius,
              boxShadow: chrome().cardShadow,
              paddingHorizontal: 12,
              paddingVertical: 11,
              gap: 11,
            });
            const activePermOpt = () =>
              PERMISSION_OPTIONS.find(
                (o) => o.id === store.settings().guardrails.defaultPermissionPolicy,
              ) ?? PERMISSION_OPTIONS[0]!;
            const activeAccentMeta = () =>
              store.accentThemes().find((a) => a.id === store.accentTheme()) ??
              store.accentThemes()[0] ??
              ACCENT_THEMES[0]!;
            const activeSurfaceMeta = () =>
              store.surfaceThemes().find((s) => s.id === store.surfaceTheme()) ??
              store.surfaceThemes()[0] ??
              SURFACE_THEMES[0]!;
            const activeAccentModeTokens = () =>
              props.themeMode() === "light" ? activeAccentMeta().light : activeAccentMeta().dark;
            const activeTriRoleMeta = () => getTriRolePreset(store.triRolePreset());
            const usingTriRoleDefaultAccent = () =>
              Boolean(activeTriRoleMeta() && !store.triRoleAccentOverride());
            const formatSurfaceName = (s: { id: string; name: string; names?: Readonly<Record<string, string>>; nameZh?: string }) =>
              resolveThemeName(store.locale(), "surface", s);
            const formatAccentName = (a: { id: string; name: string; names?: Readonly<Record<string, string>>; nameZh?: string }) =>
              resolveThemeName(store.locale(), "accent", a);

            // Unified Theme Grid items: 8 ANNA natural contrasting-color themes + external custom Surface themes
            type UnifiedThemeGridItem =
              | {
                  kind: "triRole";
                  key: string;
                  id: TriRoleThemePresetId;
                  name: string;
                  mainSwatch: string;
                  accentSwatch: string;
                  isCustomOrOverride: boolean;
                }
              | {
                  kind: "surface";
                  key: string;
                  id: string;
                  name: string;
                  mainSwatch: string;
                  accentSwatch: string;
                  isCustomOrOverride: boolean;
                };

            const unifiedThemeItems = computed<UnifiedThemeGridItem[]>(() => {
              const mode = props.themeMode();
              const activeAccentHex = activeAccentModeTokens().accent;
              const catalogSurfaces = store.surfaceThemes();
              const triItems: UnifiedThemeGridItem[] = BUILTIN_TRI_ROLE_PRESETS.map((p) => {
                const c = mode === "light" ? p.light : p.dark;
                const overriddenMeta = catalogSurfaces.find((s) => s.id === p.id && s.overridden === true);
                return {
                  kind: "triRole",
                  key: `tri:${p.id}`,
                  id: p.id,
                  name: formatSurfaceName(overriddenMeta ?? p),
                  mainSwatch: overriddenMeta
                    ? (mode === "light" ? overriddenMeta.lightPreview : overriddenMeta.darkPreview)
                    : c.secondary,
                  accentSwatch: c.primary,
                  isCustomOrOverride: Boolean(overriddenMeta),
                };
              });
              const customSurfItems: UnifiedThemeGridItem[] = catalogSurfaces
                .filter((s) => s.source === "custom")
                .map((s) => ({
                  kind: "surface",
                  key: `surf:${s.id}`,
                  id: s.id,
                  name: formatSurfaceName(s),
                  mainSwatch: mode === "light" ? s.lightPreview : s.darkPreview,
                  accentSwatch: activeAccentHex,
                  isCustomOrOverride: true,
                }));
              return [...triItems, ...customSurfItems];
            });

            const unifiedThemeCols = () => {
              const delta = fontSizeDelta();
              const w = effectiveSurfaceSplitWidth();
              if (delta >= 6 || w < 300) return 2;
              return 3;
            };

            const unifiedThemeRows = computed(() => {
              const cols = unifiedThemeCols();
              return chunkItems(unifiedThemeItems(), cols).map((items, rowIdx) => ({
                key: `theme-row-${cols}-${rowIdx}-${items.map((x) => x.key).join(",")}`,
                items,
                pads: Math.max(0, cols - items.length),
              }));
            });

            const visibleThemeRows = computed(() => {
              const rows = unifiedThemeRows();
              if (themesGridExpanded() || rows.length <= 1) return rows;
              const activePreset = store.triRolePreset();
              const activeSurf = store.surfaceTheme();
              const activeIdx = rows.findIndex((r) =>
                r.items.some((item) =>
                  item.kind === "triRole"
                    ? activePreset === item.id
                    : activePreset === null && activeSurf === item.id,
                ),
              );
              const target = rows[activeIdx >= 0 ? activeIdx : 0];
              return target ? [target] : rows;
            });

            const activeTriRoleDefaultAccent = computed(() => {
              const tri = activeTriRoleMeta();
              if (!tri) return null;
              const resolved = resolveTriRolePaletteTokens(tri, props.themeMode(), store.sidebarRailStyle());
              return {
                name: formatSurfaceName(tri),
                accent: resolved.accent.accent,
                accentBar: resolved.accent.accentBar,
                accentFg: resolved.accent.accentFg,
              };
            });

            const previewLivePalette = computed(() => {
              const hp = hoveredPresetId();
              if (hp) {
                const hoveredMeta = getTriRolePreset(hp);
                if (hoveredMeta) {
                  const res = resolveTriRolePaletteTokens(
                    hoveredMeta,
                    props.themeMode(),
                    store.sidebarRailStyle(),
                  );
                  const overridden = store.surfaceThemes().find((s) => s.id === hoveredMeta.id && s.overridden === true);
                  const surf = overridden
                    ? resolveSurfaceModeTokens(
                        props.themeMode(),
                        props.themeMode() === "light" ? overridden.light : overridden.dark,
                      )
                    : res.surface;
                  return {
                    name: formatSurfaceName(overridden ?? hoveredMeta),
                    bgBase: surf.bgBase,
                    bgFloatingPane: surf.bgFloatingPane,
                    lineSubtle: surf.lineSubtle,
                    textPrimary: surf.textPrimary,
                    textMuted: surf.textMuted,
                    accent: res.accent.accent,
                    accentBar: res.accent.accentBar,
                    sidebarBg: res.sidebar.sidebarBg,
                    sidebarActiveBg: res.sidebar.sidebarActiveBg,
                    structuralActionBg: res.sidebar.structuralActionBg,
                  };
                }
              }
              const hs = hoveredSurfaceId();
              if (hs) {
                const surfMeta = store.surfaceThemes().find((s) => s.id === hs);
                if (surfMeta) {
                  const st = resolveSurfaceModeTokens(
                    props.themeMode(),
                    props.themeMode() === "light" ? surfMeta.light : surfMeta.dark,
                  );
                  const acc = activeAccentModeTokens();
                  return {
                    name: formatSurfaceName(surfMeta),
                    bgBase: st.bgBase,
                    bgFloatingPane: st.bgFloatingPane,
                    lineSubtle: st.lineSubtle,
                    textPrimary: st.textPrimary,
                    textMuted: st.textMuted,
                    accent: acc.accent,
                    accentBar: acc.accentBar,
                    sidebarBg: store.sidebarRailStyle() === "dark" ? surfMeta.dark.bgSidebar : st.bgSidebar,
                    sidebarActiveBg: st.bgFloatingPane,
                    structuralActionBg: props.themeMode() === "light" ? surfMeta.dark.bgBase : acc.accent,
                  };
                }
              }
              const live = props.palette();
              const tri = activeTriRoleMeta();
              return {
                name: tri ? formatSurfaceName(tri) : formatSurfaceName(activeSurfaceMeta()),
                bgBase: live.bgBase,
                bgFloatingPane: live.bgFloatingPane,
                lineSubtle: live.lineSubtle,
                textPrimary: live.textPrimary,
                textMuted: live.textMuted,
                accent: live.accent,
                accentBar: live.accentBar,
                sidebarBg: live.sidebarBg,
                sidebarActiveBg: live.sidebarActiveBg,
                structuralActionBg: live.structuralActionBg,
              };
            });

            return (
              <View testID="settings-workspace-panel" style={{ gap: SPACE[3] }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(14), fontWeight: "700", color: props.palette().textPrimary }}>
                  {t(store.locale(), "settings.guardrailsTitle")}
                </Text>

                {/* Card 1: 主题与配色 (Language upfront · Color Mode · Single Live PREVIEW · Collapsible Theme Grid · Accent) */}
                <View
                  testID="settings-ws-card-appearance"
                  onLayout={(e) => {
                    syncSurfaceSplitWidth(Math.round(e.bounds.size.width) - 24);
                  }}
                  style={{ ...wsCardStyle(), gap: 9 }}
                >
                  {/* Unified Header: Title + Active Theme Label + External Themes Dir / Reload */}
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: SPACE[2],
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], flexShrink: 1, minWidth: 0 }}>
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          fontWeight: "700",
                          color: props.palette().textPrimary,
                          flexShrink: 0,
                        }}
                      >
                        {t(store.locale(), "settings.wsSectionAppearance")}
                      </Text>
                      <Text
                        testID="settings-surface-active-label"
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().textMuted,
                          flexShrink: 1,
                          numberOfLines: 1,
                          textOverflow: "ellipsis",
                        }}
                      >
                        {activeTriRoleMeta()
                          ? formatSurfaceName(activeTriRoleMeta()!)
                          : formatSurfaceName(activeSurfaceMeta())}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1], flexShrink: 0 }}>
                      <If when={store.themeNotice() !== null}>
                        <Text
                          testID="settings-themes-notice"
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11),
                            color:
                              store.themeNotice()?.tone === "warn"
                                ? props.palette().amberText
                                : props.palette().greenText,
                            marginRight: SPACE[1],
                            numberOfLines: 1,
                            textOverflow: "ellipsis",
                          }}
                        >
                          {store.themeNotice()?.text ?? ""}
                        </Text>
                      </If>
                      <View
                        role="button"
                        testID="settings-themes-open-dir-btn"
                        accessibilityLabel={t(store.locale(), "settings.themesOpenDirTooltip")}
                        tooltip={
                          <Tooltip
                            placement="top"
                            offset={6}
                            delay={160}
                            style={{
                              ...floatingSurfaceStyle(props.palette()),
                              borderRadius: props.palette().radius.sm,
                              paddingHorizontal: SPACE[2],
                              paddingVertical: SPACE[1],
                            }}
                          >
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                              {t(store.locale(), "settings.themesOpenDirTooltip")}
                            </Text>
                          </Tooltip>
                        }
                        onPress={() => void store.openThemesDir()}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          width: 24,
                          height: 24,
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: chrome().chipBg,
                          borderWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          cursor: "pointer",
                        }}
                      >
                        <SolarIcon name="folder" size={13} color={props.palette().textSecondary} />
                      </View>
                      <View
                        role="button"
                        testID="settings-themes-reload-btn"
                        accessibilityLabel={t(store.locale(), "settings.themesReloadTooltip")}
                        tooltip={
                          <Tooltip
                            placement="top"
                            offset={6}
                            delay={160}
                            style={{
                              ...floatingSurfaceStyle(props.palette()),
                              borderRadius: props.palette().radius.sm,
                              paddingHorizontal: SPACE[2],
                              paddingVertical: SPACE[1],
                            }}
                          >
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                              {t(store.locale(), "settings.themesReloadTooltip")}
                            </Text>
                          </Tooltip>
                        }
                        onPress={() => void store.reloadThemes()}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          width: 24,
                          height: 24,
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: chrome().chipBg,
                          borderWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          opacity: store.themesReloading() ? 0.55 : 1,
                          cursor: "pointer",
                        }}
                      >
                        <SolarIcon name="refresh" size={13} color={props.palette().textSecondary} />
                      </View>
                    </View>
                  </View>

                  {/* Invalid external theme JSON warning banner (safe fallback active) */}
                  <If when={store.themeLoadErrors().length > 0}>
                    <View
                      testID="settings-themes-error-banner"
                      style={{
                        backgroundColor: props.palette().amberTint,
                        borderWidth: 1,
                        borderColor: props.palette().amber,
                        borderRadius: props.palette().radius.sm,
                        paddingHorizontal: SPACE[2],
                        paddingVertical: SPACE[1] + 2,
                        gap: SPACE[1],
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
                        <SolarIcon name="danger-triangle" size={13} color={props.palette().amberText} />
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11),
                            fontWeight: "600",
                            color: props.palette().amberText,
                            flexShrink: 1,
                          }}
                        >
                          {t(store.locale(), "settings.themesErrorBanner", {
                            count: store.themeLoadErrors().length,
                          })}
                        </Text>
                      </View>
                      <Each of={store.themeLoadErrors().slice(0, 3)} key={(e) => `${e.fileName}:${e.message}`}>
                        {(errAcc) => (
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              color: props.palette().textSecondary,
                              numberOfLines: 2,
                              textOverflow: "ellipsis",
                            }}
                          >
                            {`${errAcc().fileName}: ${errAcc().message}`}
                          </Text>
                        )}
                      </Each>
                    </View>
                  </If>

                  {/* Interface Language — Upfront & Immediately Visible */}
                  <WorkspaceSettingRow
                    testID="settings-row-language"
                    labelTestID="settings-label-language"
                    label={() => t(store.locale(), "settings.guardrailsLangHeader")}
                    palette={props.palette}
                    control={
                      <SegmentedControl
                        testID="settings-seg-language"
                        value={() => store.locale()}
                        onChange={(loc) => store.setLocale(loc)}
                        palette={props.palette}
                        options={() => [
                          { id: "zh" as const, label: t(store.locale(), "settings.languageZh"), testID: "settings-lang-zh" },
                          { id: "en" as const, label: t(store.locale(), "settings.languageEn"), testID: "settings-lang-en" },
                        ]}
                      />
                    }
                  />

                  {/* Color Mode (Dark / Light) — Sliding Segmented Control */}
                  <WorkspaceSettingRow
                    testID="settings-row-theme-mode"
                    labelTestID="settings-label-theme-mode"
                    label={() => t(store.locale(), "settings.themeModeLabel")}
                    palette={props.palette}
                    control={
                      <SegmentedControl
                        testID="settings-seg-theme-mode"
                        value={props.themeMode}
                        onChange={(m) => props.onSetTheme(m)}
                        palette={props.palette}
                        options={() => [
                          { id: "dark" as const, label: t(store.locale(), "settings.themeModeDark"), icon: "moon", testID: "settings-mode-dark" },
                          { id: "light" as const, label: t(store.locale(), "settings.themeModeLight"), icon: "sun", testID: "settings-mode-light" },
                        ]}
                      />
                    }
                  />

                  {/* SINGLE Unified Theme Studio: Top Live PREVIEW + Collapsible 3-Col Theme Grid */}
                  <View testID="settings-theme-studio" style={{ width: "100%", minWidth: 0, gap: SPACE[2] }}>
                    {/* Sole Real-Time PREVIEW · Built from the live tokens Mini-Workbench */}
                    {(() => {
                      const pv = previewLivePalette;
                      const cardR = () => props.palette().radius.md;
                      const innerR = () => props.palette().radius.sm;
                      const barScale = () => 1 + Math.min(4, fontSizeDelta()) * 0.08;
                      return (
                        <View
                          testID="settings-theme-live-preview"
                          accessibilityLabel={pv().name}
                          style={{
                            borderRadius: cardR(),
                            backgroundColor: props.palette().bgSurface,
                            borderWidth: 1,
                            borderColor: props.palette().lineSubtle,
                            padding: 7,
                            gap: 5,
                          }}
                        >
                          <Text
                            testID="settings-theme-preview-kicker"
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10),
                              fontWeight: "700",
                              letterSpacing: 0.5,
                              color: props.palette().textPrimary,
                              numberOfLines: 1,
                            }}
                          >
                            {`${t(store.locale(), "settings.triRolePreviewKicker")} · ${t(store.locale(), "settings.triRolePreviewSub")} · ${pv().name} · ${props.palette().cornerRadius}px`}
                          </Text>

                          {/* Mini Workbench Canvas */}
                          <View
                            testID="settings-theme-preview-canvas"
                            style={{
                              height: 62,
                              borderRadius: innerR(),
                              backgroundColor: pv().bgBase,
                              borderWidth: 1,
                              borderColor: pv().lineSubtle,
                              padding: 5,
                              flexDirection: "row",
                              gap: 5,
                            }}
                          >
                            {/* Mini Structural Left Rail */}
                            <View
                              testID="settings-theme-preview-rail"
                              style={{
                                width: 48,
                                borderRadius: innerR(),
                                backgroundColor: pv().sidebarBg,
                                padding: 5,
                                justifyContent: "space-between",
                              }}
                            >
                              <View
                                style={{
                                  height: 8,
                                  borderRadius: Math.min(4, innerR()),
                                  backgroundColor: pv().sidebarActiveBg,
                                }}
                              />
                              <View
                                style={{
                                  height: 3,
                                  width: "76%",
                                  borderRadius: 999,
                                  backgroundColor: pv().accentBar,
                                }}
                              />
                            </View>

                            {/* Mini Main Floating Card */}
                            <View
                              testID="settings-theme-preview-card"
                              style={{
                                flex: 1,
                                borderRadius: innerR(),
                                backgroundColor: pv().bgFloatingPane,
                                borderWidth: 1,
                                borderColor: pv().lineSubtle,
                                padding: 6,
                                justifyContent: "space-between",
                              }}
                            >
                              <View
                                style={{
                                  height: Math.round(4 * barScale()),
                                  width: "56%",
                                  borderRadius: 999,
                                  backgroundColor: pv().textPrimary,
                                  opacity: 0.78,
                                }}
                              />
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "flex-end",
                                  gap: 5,
                                }}
                              >
                                <View
                                  style={{
                                    height: 9,
                                    width: 24,
                                    borderRadius: props.palette().radius.pill,
                                    backgroundColor: pv().structuralActionBg,
                                  }}
                                />
                                <View
                                  testID="settings-theme-preview-cta"
                                  style={{
                                    height: 9,
                                    width: 18,
                                    borderRadius: props.palette().radius.pill,
                                    backgroundColor: pv().accent,
                                  }}
                                />
                              </View>
                            </View>
                          </View>
                        </View>
                      );
                    })()}

                    {/* Unified 3-Column Rounded-Rectangle Theme Grid (defaults to active row + expand toggle) */}
                    <View
                      testID="settings-surface-grid"
                      style={{ width: "100%", minWidth: 0, gap: SPACE[1] }}
                    >
                      <Each of={visibleThemeRows()} key={(r) => r.key}>
                        {(rowAcc) => (
                          <View
                            style={{
                              width: "100%",
                              minWidth: 0,
                              flexDirection: "row",
                              alignItems: "stretch",
                              gap: SPACE[1],
                            }}
                          >
                            <Each of={rowAcc().items} key={(item) => item.key}>
                              {(itemAcc) => {
                                const item = () => itemAcc();
                                const active = () =>
                                  item().kind === "triRole"
                                    ? store.triRolePreset() === item().id
                                    : store.triRolePreset() === null && store.surfaceTheme() === item().id;
                                const blockR = () => Math.min(3, Math.max(0, Math.round(props.palette().cornerRadius / 3)));
                                return (
                                  <View
                                    role="button"
                                    testID={
                                      item().kind === "triRole"
                                        ? `settings-preset-${item().id}`
                                        : `settings-surface-${item().id}`
                                    }
                                    accessibilityLabel={item().name}
                                    accessibilityState={{ selected: active() }}
                                    onPress={() => {
                                      const cur = item();
                                      if (cur.kind === "triRole") {
                                        store.setTriRolePreset(cur.id);
                                      } else {
                                        store.setSurfaceTheme(cur.id);
                                      }
                                    }}
                                    onMouseEnter={() => {
                                      if (isSettingsScrollHoverLocked()) return;
                                      const cur = item();
                                      if (cur.kind === "triRole") {
                                        hoveredSurfaceId.set(null);
                                        hoveredPresetId.set(cur.id);
                                      } else {
                                        hoveredPresetId.set(null);
                                        hoveredSurfaceId.set(cur.id);
                                      }
                                    }}
                                    onMouseLeave={() => {
                                      const cur = item();
                                      if (cur.kind === "triRole") {
                                        hoveredPresetId.update((v) => (v === cur.id ? null : v));
                                      } else {
                                        hoveredSurfaceId.update((v) => (v === cur.id ? null : v));
                                      }
                                    }}
                                    hoverStyle={
                                      active() ? undefined : { backgroundColor: props.palette().bgHover }
                                    }
                                    style={{
                                      ...HOVER_TRANSITION,
                                      flex: 1,
                                      flexBasis: 0,
                                      minWidth: 0,
                                      minHeight: 32,
                                      paddingHorizontal: 7,
                                      paddingVertical: 5,
                                      flexDirection: "row",
                                      alignItems: "center",
                                      justifyContent: "flex-start",
                                      gap: 5,
                                      borderRadius: props.palette().radius.md,
                                      backgroundColor: active()
                                        ? props.palette().bgElevated
                                        : props.palette().mode === "light"
                                          ? props.palette().bgSurface
                                          : props.palette().bgInput,
                                      borderWidth: 1,
                                      borderColor: active()
                                        ? props.palette().lineStrong
                                        : props.palette().lineSubtle,
                                      boxShadow:
                                        active() && !shouldSuppressScrollCardShadow()
                                          ? props.palette().shadowCard
                                          : undefined,
                                      cursor: "pointer",
                                    }}
                                  >
                                    {/* Left Dual Color Blocks: Large Structural Main Block (12x12) + Small Accent Block (7x7) */}
                                    <View
                                      testID={
                                        item().kind === "triRole"
                                          ? `settings-theme-swatch-main-${item().id}`
                                          : undefined
                                      }
                                      style={{
                                        width: 12,
                                        height: 12,
                                        borderRadius: blockR(),
                                        backgroundColor: item().mainSwatch,
                                        borderWidth: 1,
                                        borderColor: props.palette().lineDefault,
                                        flexShrink: 0,
                                      }}
                                    />
                                    <View
                                      testID={
                                        item().kind === "triRole"
                                          ? `settings-theme-swatch-accent-${item().id}`
                                          : undefined
                                      }
                                      style={{
                                        width: 7,
                                        height: 7,
                                        marginLeft: -4,
                                        marginTop: 5,
                                        borderRadius: Math.max(0, blockR() - 1),
                                        backgroundColor: item().accentSwatch,
                                        borderWidth: 1,
                                        borderColor: props.palette().lineSubtle,
                                        flexShrink: 0,
                                      }}
                                    />
                                    <Text
                                      testID={
                                        item().kind === "triRole"
                                          ? `settings-preset-label-${item().id}`
                                          : `settings-surface-label-${item().id}`
                                      }
                                      style={{
                                        fontFamily: FONT_SANS,
                                        fontSize: fs(11),
                                        lineHeight: Math.round(fs(11) * 1.32),
                                        fontWeight: active() ? "600" : "400",
                                        color: active()
                                          ? props.palette().textPrimary
                                          : props.palette().textSecondary,
                                        textAlign: "left",
                                        numberOfLines: 1,
                                        textOverflow: "ellipsis",
                                        flex: 1,
                                        minWidth: 0,
                                      }}
                                    >
                                      {item().name}
                                    </Text>
                                    <If when={item().isCustomOrOverride}>
                                      <View
                                        style={{
                                          width: 5,
                                          height: 5,
                                          borderRadius: 3,
                                          backgroundColor: props.palette().textMuted,
                                          flexShrink: 0,
                                        }}
                                      />
                                    </If>
                                  </View>
                                );
                              }}
                            </Each>
                            <Each
                              of={Array.from({ length: rowAcc().pads }, (_, i) => i)}
                              key={(i) => `theme-pad-${i}`}
                            >
                              {(padIdx) => (
                                <View
                                  testID={`settings-surface-pad-${untracked(padIdx)}`}
                                  style={{
                                    flex: 1,
                                    flexBasis: 0,
                                    minWidth: 0,
                                    paddingHorizontal: 7,
                                    paddingVertical: 5,
                                    borderWidth: 1,
                                    borderColor: "transparent",
                                    backgroundColor: "transparent",
                                    pointerEvents: "none",
                                  }}
                                />
                              )}
                            </Each>
                          </View>
                        )}
                      </Each>
                      <If when={unifiedThemeRows().length > 1}>
                        <View
                          role="button"
                          testID="settings-themes-expand-btn"
                          accessibilityState={{ expanded: themesGridExpanded() }}
                          onPress={() => themesGridExpanded.update((v) => !v)}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{
                            ...HOVER_TRANSITION,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 4,
                            height: 26,
                            marginTop: 2,
                            borderRadius: props.palette().radius.sm,
                            borderWidth: 1,
                            borderColor: props.palette().lineSubtle,
                            backgroundColor: props.palette().bgSurface,
                            cursor: "pointer",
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
                            {themesGridExpanded()
                              ? t(store.locale(), "settings.themesCollapse")
                              : t(store.locale(), "settings.themesExpandAll", {
                                  count: unifiedThemeItems().length,
                                })}
                          </Text>
                          <SolarIcon
                            name={themesGridExpanded() ? "chevron-up" : "chevron-down"}
                            size={11}
                            color={props.palette().textMuted}
                          />
                        </View>
                      </If>
                    </View>
                  </View>

                  {/* Accent Color — Pinned Theme Default + Single-Row Horizontal 16-Color Rainbow Wheel Rail */}
                  <View
                    testID="settings-accent-section"
                    style={{
                      gap: SPACE[2],
                      paddingTop: SPACE[2],
                      borderTopWidth: 1,
                      borderTopColor: props.palette().lineSubtle,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: SPACE[2],
                      }}
                    >
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
                        {t(store.locale(), "settings.themeAccentLabel")}
                      </Text>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
                        <View
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: props.palette().radius.pill,
                            backgroundColor: props.palette().accentBar,
                          }}
                        />
                        <Text
                          testID="settings-accent-active-label"
                          style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}
                        >
                          {usingTriRoleDefaultAccent() && activeTriRoleDefaultAccent()
                            ? `${activeTriRoleDefaultAccent()!.name} ${t(store.locale(), "settings.themeDefaultAccent")} · ${activeTriRoleDefaultAccent()!.accentBar.toUpperCase()}`
                            : `${formatAccentName(activeAccentMeta())} · ${activeAccentMeta().swatch.toUpperCase()}`}
                        </Text>
                      </View>
                    </View>
                    <View
                      testID="settings-accent-swatch-row"
                      style={{
                        position: "relative",
                        flexDirection: "row",
                        alignItems: "stretch",
                        width: "100%",
                        minWidth: 0,
                      }}
                    >
                      <View
                        testID="settings-accent-divider"
                        style={{
                          position: "absolute",
                          top: ACCENT_BAR_STAGE_HEIGHT,
                          left: 0,
                          right: 0,
                          height: 1,
                          backgroundColor: props.palette().lineDefault,
                          pointerEvents: "none",
                        }}
                      />
                      {/* Theme Built-In Default Accent Pinned First (when a built-in natural theme is active) */}
                      <If when={activeTriRoleDefaultAccent() !== null}>
                        {() => {
                          const def = () => activeTriRoleDefaultAccent()!;
                          const isDefaultActive = () => usingTriRoleDefaultAccent();
                          const defaultHovered = signal(false);
                          const isHovered = () => defaultHovered();
                          const hexCode = () => def().accentBar.toUpperCase();
                          return (
                            <View
                              role="button"
                              testID="settings-accent-theme-default"
                              accessibilityLabel={`${def().name} ${t(store.locale(), "settings.themeDefaultAccent")} ${hexCode()}`}
                              accessibilityState={{ selected: isDefaultActive() }}
                              onPress={() => store.clearTriRoleAccentOverride()}
                              onMouseEnter={() => {
                                if (!isSettingsScrollHoverLocked()) defaultHovered.set(true);
                              }}
                              onMouseLeave={() => defaultHovered.set(false)}
                              style={{
                                width: 56,
                                flexShrink: 0,
                                alignItems: "stretch",
                                paddingRight: 5,
                                marginRight: 4,
                                borderRightWidth: 1,
                                borderRightColor: props.palette().lineSubtle,
                                cursor: "pointer",
                              }}
                            >
                              <View
                                style={{
                                  height: ACCENT_BAR_STAGE_HEIGHT,
                                  paddingHorizontal: 4,
                                  justifyContent: "flex-end",
                                  alignItems: "center",
                                }}
                              >
                                <View
                                  testID="settings-accent-bar-theme-default"
                                  style={{
                                    width: "100%",
                                    maxWidth: 30,
                                    height: Math.min(
                                      ACCENT_BAR_MAX_HEIGHT,
                                      28 + (isDefaultActive() ? 6 : 0),
                                    ),
                                    borderTopLeftRadius: 6,
                                    borderTopRightRadius: 6,
                                    backgroundColor: def().accent,
                                    alignItems: "center",
                                    justifyContent: "flex-start",
                                    paddingTop: 5,
                                    opacity: isDefaultActive() || isHovered() ? 1 : 0.88,
                                  }}
                                >
                                  <If when={isDefaultActive()}>
                                    <SolarIcon name="check" size={10} color={def().accentFg} />
                                  </If>
                                </View>
                              </View>
                              <View
                                style={{
                                  height: Math.max(18, Math.round(fs(9.5) * 1.4) + 6),
                                  paddingTop: 6,
                                  justifyContent: "flex-start",
                                  alignItems: "center",
                                }}
                              >
                                <Text
                                  testID="settings-accent-hex-theme-default"
                                  style={{
                                    paddingHorizontal: 1,
                                    textAlign: "center",
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(9.5),
                                    fontWeight: isDefaultActive() ? "700" : "500",
                                    color: isDefaultActive()
                                      ? props.palette().textPrimary
                                      : props.palette().textMuted,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {t(store.locale(), "settings.themeDefaultAccent")}
                                </Text>
                              </View>
                            </View>
                          );
                        }}
                      </If>
                      {/* Single-Row Horizontal Scroll Rail (16 Rainbow Accents + Any External Custom Accents; Zero PushLayer) */}
                      <Scroll
                        ref={(r) => {
                          accentRailScrollRef = r;
                        }}
                        testID="settings-accent-scroll-rail"
                        horizontal
                        scrollbar={false}
                        {...glideScroll()}
                        onLayout={(e) => {
                          const w = e?.bounds?.size?.width ?? 0;
                          if (w > 0) accentRailViewportW = w;
                        }}
                        onScroll={(e) => {
                          accentRailScrollX = e.offset.x;
                          if (e.size.width > 0) accentRailViewportW = e.size.width;
                          if (e.contentSize.width > 0) accentRailContentW = e.contentSize.width;
                        }}
                        style={{ flex: 1, minWidth: 0, overflow: "hidden" }}
                        contentStyle={{
                          flexDirection: "row",
                          flexWrap: "nowrap",
                          alignItems: "stretch",
                        }}
                      >
                        <View
                          testID="settings-accent-scroll-content"
                          onWheel={handleAccentRailWheel}
                          onLayout={(e) => {
                            const w = e?.bounds?.size?.width ?? 0;
                            if (w > 0) accentRailContentW = w;
                          }}
                          style={{
                            flexDirection: "row",
                            flexWrap: "nowrap",
                            alignItems: "stretch",
                          }}
                        >
                          <Each of={store.accentThemes()} key={(a) => a.id}>
                            {(accAcc, idxAcc) => {
                              const acc = () => accAcc();
                              const idx = () => idxAcc();
                              const active = () =>
                                !usingTriRoleDefaultAccent() && store.accentTheme() === acc().id;
                              const barHovered = signal(false);
                              const hovered = () => barHovered();
                              const showHex = () => active() || hovered();
                              const accTokens = () =>
                                props.themeMode() === "light" ? acc().light : acc().dark;
                              const hexCode = () => acc().swatch.toUpperCase();
                              const hexSlotHeight = () => Math.max(18, Math.round(fs(9.5) * 1.4) + 6);
                              const barHeight = () =>
                                Math.min(
                                  ACCENT_BAR_MAX_HEIGHT,
                                  resolveAccentBarHeight(acc().id, idx()) + (active() ? 6 : 0),
                                );
                              return (
                                <View
                                  role="button"
                                  testID={`settings-accent-${acc().id}`}
                                  accessibilityLabel={`${formatAccentName(acc())} ${hexCode()}`}
                                  accessibilityState={{ selected: active() }}
                                  onPress={() => store.setAccentTheme(acc().id)}
                                  onMouseEnter={() => {
                                    if (!isSettingsScrollHoverLocked()) barHovered.set(true);
                                  }}
                                  onMouseLeave={() => barHovered.set(false)}
                                  style={{
                                    width: 50,
                                    flexShrink: 0,
                                    alignItems: "stretch",
                                    cursor: "pointer",
                                  }}
                                >
                                  {/* Fixed-height bar stage: top-rounded bar truncated flat on divider line */}
                                  <View
                                    style={{
                                      height: ACCENT_BAR_STAGE_HEIGHT,
                                      paddingHorizontal: 5,
                                      justifyContent: "flex-end",
                                      alignItems: "center",
                                    }}
                                  >
                                    <View
                                      testID={`settings-accent-bar-${acc().id}`}
                                      style={{
                                        width: "100%",
                                        maxWidth: 30,
                                        height: barHeight(),
                                        borderTopLeftRadius: 6,
                                        borderTopRightRadius: 6,
                                        borderBottomLeftRadius: 0,
                                        borderBottomRightRadius: 0,
                                        backgroundColor: acc().swatch,
                                        alignItems: "center",
                                        justifyContent: "flex-start",
                                        paddingTop: 5,
                                        opacity: active() || hovered() ? 1 : 0.88,
                                      }}
                                    >
                                      <If when={active()}>
                                        <SolarIcon
                                          name="check"
                                          size={10}
                                          color={accTokens().accentFg}
                                        />
                                      </If>
                                    </View>
                                  </View>

                                  {/* Fixed-height Hex slot below divider: permanently mounted opacity toggle (0 Yoga reflow on hover) */}
                                  <View
                                    style={{
                                      height: hexSlotHeight(),
                                      paddingTop: 6,
                                      justifyContent: "flex-start",
                                      alignItems: "center",
                                    }}
                                  >
                                    <Text
                                      testID={showHex() ? `settings-accent-hex-${acc().id}` : undefined}
                                      style={{
                                        paddingHorizontal: 1,
                                        textAlign: "center",
                                        fontFamily: FONT_MONO,
                                        fontSize: fs(9.5),
                                        fontWeight: active() ? "700" : "500",
                                        color: active()
                                          ? props.palette().textPrimary
                                          : props.palette().textSecondary,
                                        opacity: showHex() ? 1 : 0,
                                        numberOfLines: 1,
                                      }}
                                    >
                                      {hexCode()}
                                    </Text>
                                  </View>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </Scroll>
                    </View>
                  </View>
                </View>

                {/* Card 1b: 布局、字号与动效 (Sidebar Rail · Chat Rail · Corner Radius · Font Size · UI Animations) */}
                <View testID="settings-ws-card-layout" style={{ ...wsCardStyle(), gap: 9 }}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(store.locale(), "settings.wsSectionLayout")}
                  </Text>

                  {/* Left Sidebar Rail Style (Dark Structural Rail / Follow Light) */}
                  <WorkspaceSettingRow
                    testID="settings-row-sidebar-rail"
                    labelTestID="settings-label-sidebar-rail"
                    label={() => t(store.locale(), "settings.sidebarRailLabel")}
                    palette={props.palette}
                    control={
                      <SegmentedControl<SidebarRailStyle>
                        testID="settings-seg-sidebar-rail"
                        value={() => store.sidebarRailStyle()}
                        onChange={(style) => store.setSidebarRailStyle(style)}
                        palette={props.palette}
                        options={() => [
                          { id: "dark" as const, label: t(store.locale(), "settings.sidebarRailDark"), testID: "settings-rail-dark" },
                          { id: "light" as const, label: t(store.locale(), "settings.sidebarRailLight"), testID: "settings-rail-light" },
                        ]}
                      />
                    }
                  />

                  {/* Session Tool & Timeline Rail Position (Left / Right, default Right) */}
                  <WorkspaceSettingRow
                    testID="settings-row-chat-rail-position"
                    labelTestID="settings-label-chat-rail-position"
                    label={() => t(store.locale(), "settings.chatRailPositionLabel")}
                    palette={props.palette}
                    control={
                      <SegmentedControl<ChatRailPosition>
                        testID="settings-seg-chat-rail-position"
                        value={() => store.settings().chatRailPosition}
                        onChange={(pos) => store.setChatRailPosition(pos)}
                        palette={props.palette}
                        options={() => [
                          { id: "left" as const, label: t(store.locale(), "settings.chatRailPositionLeft"), testID: "settings-chat-rail-left" },
                          { id: "right" as const, label: t(store.locale(), "settings.chatRailPositionRight"), testID: "settings-chat-rail-right" },
                        ]}
                      />
                    }
                  />

                  {/* Global Corner Radius (0px = sharp .. 16px, default 6px) — Numeric Input + ▲/▼ Stepper */}
                  <WorkspaceSettingRow
                    testID="settings-row-corner-radius"
                    labelTestID="settings-label-corner-radius"
                    hintTestID="settings-hint-corner-radius"
                    label={() => t(store.locale(), "settings.cornerRadiusLabel")}
                    inlineHint={() => `${CORNER_RADIUS_MIN}~${CORNER_RADIUS_MAX} px`}
                    palette={props.palette}
                    control={
                      <CornerRadiusStepper
                        value={() => store.cornerRadius()}
                        onChange={(r) => store.setCornerRadius(r)}
                        palette={props.palette}
                        locale={() => store.locale()}
                      />
                    }
                  />

                  {/* Global Font Size Offset (+0 .. +8) — Numeric Input + ▲/▼ Stepper */}
                  <WorkspaceSettingRow
                    testID="settings-row-font-size-delta"
                    labelTestID="settings-label-font-size-delta"
                    hintTestID="settings-hint-font-size-delta"
                    label={() => t(store.locale(), "settings.fontSizeDeltaLabel")}
                    inlineHint={() => {
                      const delta = fontSizeDelta();
                      const bodyBase = TYPE_SCALE.body;
                      const uiBase = TYPE_SCALE.ui;
                      return delta > 0
                        ? t(store.locale(), "settings.fontSizeDeltaHintWithCurrent", {
                            bodyBase,
                            uiBase,
                            bodyNow: bodyBase + delta,
                            uiNow: uiBase + delta,
                          })
                        : t(store.locale(), "settings.fontSizeDeltaHint", {
                            bodyBase,
                            uiBase,
                          });
                    }}
                    palette={props.palette}
                    control={
                      <FontSizeDeltaStepper
                        palette={props.palette}
                        locale={() => store.locale()}
                      />
                    }
                  />

                  {/* UI Animations Toggle (Off = instant 0ms hard-cuts across all tabs/panes/popovers) */}
                  <WorkspaceSettingRow
                    testID="settings-row-ui-animations"
                    labelTestID="settings-label-ui-animations"
                    label={() => t(store.locale(), "settings.uiAnimationsLabel")}
                    palette={props.palette}
                    control={
                      <SegmentedControl<"off" | "on">
                        testID="settings-ui-animations-toggle"
                        value={() => (store.settings().uiAnimationsEnabled ? "on" : "off")}
                        onChange={(v) => {
                          const next = v === "on";
                          if (next !== store.settings().uiAnimationsEnabled) {
                            store.setUiAnimationsEnabled(next);
                          }
                        }}
                        palette={props.palette}
                        options={() => [
                          {
                            id: "off" as const,
                            label: t(store.locale(), "settings.uiAnimationsOff"),
                            testID: "settings-ui-animations-off",
                          },
                          {
                            id: "on" as const,
                            label: t(store.locale(), "settings.uiAnimationsOn"),
                            testID: "settings-ui-animations-on",
                          },
                        ]}
                      />
                    }
                  />

                  {/* Native Tunable Matte Grain Texture Overlay (zero per-frame CPU, pre-cached PNG tile) */}
                  <WorkspaceSettingRow
                    testID="settings-row-matte-grain"
                    labelTestID="settings-label-matte-grain"
                    label={() => t(store.locale(), "settings.matteGrainLabel")}
                    hint={() => t(store.locale(), "settings.matteGrainHint")}
                    palette={props.palette}
                    control={
                      <SegmentedControl<"off" | "on">
                        testID="settings-matte-grain-toggle"
                        value={() => (store.matteGrain().enabled ? "on" : "off")}
                        onChange={(v) => {
                          store.setMatteGrain({ enabled: v === "on" });
                        }}
                        palette={props.palette}
                        options={() => [
                          {
                            id: "off" as const,
                            label: t(store.locale(), "settings.matteGrainOff"),
                            testID: "settings-matte-grain-off",
                          },
                          {
                            id: "on" as const,
                            label: t(store.locale(), "settings.matteGrainOn"),
                            testID: "settings-matte-grain-on",
                          },
                        ]}
                      />
                    }
                  />

                  <If when={store.matteGrain().enabled}>
                    <View
                      testID="settings-matte-grain-controls"
                      style={{
                        gap: 8,
                        paddingLeft: 10,
                        paddingVertical: 4,
                        borderLeftWidth: 2,
                        borderLeftColor: props.palette().lineDefault,
                      }}
                    >
                      {/* 1. Grain Intensity / Opacity (`0% ~ 35%`) */}
                      <WorkspaceSettingRow
                        testID="settings-row-matte-grain-opacity"
                        labelTestID="settings-label-matte-grain-opacity"
                        label={() => t(store.locale(), "settings.matteGrainOpacityLabel")}
                        inlineHint={() => `${MATTE_GRAIN_OPACITY_MIN}%~${MATTE_GRAIN_OPACITY_MAX}%`}
                        palette={props.palette}
                        control={
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                              {([8, 14, 22, 30] as const).map((preset) => (
                                <View
                                  role="button"
                                  testID={`settings-matte-grain-opacity-preset-${preset}`}
                                  onPress={() => store.setMatteGrain({ opacity: preset })}
                                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                  style={{
                                    ...HOVER_TRANSITION,
                                    paddingHorizontal: 6,
                                    paddingVertical: 3,
                                    borderRadius: props.palette().radius.sm,
                                    borderWidth: 1,
                                    borderColor:
                                      store.matteGrain().opacity === preset
                                        ? props.palette().accentBar
                                        : props.palette().lineSubtle,
                                    backgroundColor:
                                      store.matteGrain().opacity === preset
                                        ? props.palette().accentTint
                                        : props.palette().bgSurface,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(10),
                                      fontWeight: store.matteGrain().opacity === preset ? "700" : "500",
                                      color:
                                        store.matteGrain().opacity === preset
                                          ? props.palette().accentText
                                          : props.palette().textSecondary,
                                      fontVariant: ["tabular-nums"],
                                    }}
                                  >
                                    {`${preset}%`}
                                  </Text>
                                </View>
                              ))}
                            </View>
                            <NumericStepper
                              testID="settings-matte-grain-opacity-stepper"
                              inputTestID="settings-matte-grain-opacity-input"
                              incTestID="settings-matte-grain-opacity-inc"
                              decTestID="settings-matte-grain-opacity-dec"
                              incLabel={() => t(store.locale(), "settings.matteGrainOpacityInc")}
                              decLabel={() => t(store.locale(), "settings.matteGrainOpacityDec")}
                              value={() => store.matteGrain().opacity}
                              min={MATTE_GRAIN_OPACITY_MIN}
                              max={MATTE_GRAIN_OPACITY_MAX}
                              maxLength={4}
                              format={formatMatteGrainOpacity}
                              parse={parseMatteGrainOpacityInput}
                              onChange={(next) => store.setMatteGrain({ opacity: next })}
                              palette={props.palette}
                            />
                          </View>
                        }
                      />

                      {/* 2. Grain Fineness (`fine` / `standard` / `film`) */}
                      <WorkspaceSettingRow
                        testID="settings-row-matte-grain-density"
                        labelTestID="settings-label-matte-grain-density"
                        label={() => t(store.locale(), "settings.matteGrainDensityLabel")}
                        palette={props.palette}
                        control={
                          <SegmentedControl<MatteGrainDensity>
                            testID="settings-seg-matte-grain-density"
                            value={() => store.matteGrain().density}
                            onChange={(density) => store.setMatteGrain({ density })}
                            palette={props.palette}
                            options={() => [
                              {
                                id: "fine" as const,
                                label: t(store.locale(), "settings.matteGrainDensityFine"),
                                testID: "settings-matte-grain-density-fine",
                              },
                              {
                                id: "standard" as const,
                                label: t(store.locale(), "settings.matteGrainDensityStandard"),
                                testID: "settings-matte-grain-density-standard",
                              },
                              {
                                id: "film" as const,
                                label: t(store.locale(), "settings.matteGrainDensityFilm"),
                                testID: "settings-matte-grain-density-film",
                              },
                            ]}
                          />
                        }
                      />

                      {/* 3. Grain Scope (`sidebar` / `workbench`) */}
                      <WorkspaceSettingRow
                        testID="settings-row-matte-grain-scope"
                        labelTestID="settings-label-matte-grain-scope"
                        label={() => t(store.locale(), "settings.matteGrainScopeLabel")}
                        palette={props.palette}
                        control={
                          <SegmentedControl<MatteGrainScope>
                            testID="settings-seg-matte-grain-scope"
                            value={() => store.matteGrain().scope}
                            onChange={(scope) => store.setMatteGrain({ scope })}
                            palette={props.palette}
                            options={() => [
                              {
                                id: "sidebar" as const,
                                label: t(store.locale(), "settings.matteGrainScopeSidebar"),
                                testID: "settings-matte-grain-scope-sidebar",
                              },
                              {
                                id: "workbench" as const,
                                label: t(store.locale(), "settings.matteGrainScopeWorkbench"),
                                testID: "settings-matte-grain-scope-workbench",
                              },
                            ]}
                          />
                        }
                      />
                    </View>
                  </If>

                  {/* Optional Scene Backdrop (default strictly OFF, Home/Chat independent image + scrim) */}
                  <WorkspaceSettingRow
                    testID="settings-row-scene-backdrop"
                    labelTestID="settings-label-scene-backdrop"
                    label={() => t(store.locale(), "settings.sceneBackdropLabel")}
                    hint={() => t(store.locale(), "settings.sceneBackdropHint")}
                    dividerTop
                    palette={props.palette}
                    control={
                      <SegmentedControl<"off" | "on">
                        testID="settings-scene-backdrop-toggle"
                        value={() => (store.sceneBackdrop().enabled ? "on" : "off")}
                        onChange={(v) => {
                          if (v === "on") {
                            const cur = store.sceneBackdrop();
                            if (!cur.homeImage && !cur.chatImage) {
                              const first = SCENE_BACKDROP_PRESETS[0]!;
                              store.setSceneBackdrop({
                                enabled: true,
                                homeImage: first.homeImage,
                                chatImage: first.chatImage,
                                scrimOpacity: first.scrimOpacity,
                              });
                            } else {
                              store.setSceneBackdrop({ enabled: true });
                            }
                          } else {
                            store.setSceneBackdrop({ enabled: false });
                          }
                        }}
                        palette={props.palette}
                        options={() => [
                          {
                            id: "off" as const,
                            label: t(store.locale(), "settings.sceneBackdropOff"),
                            testID: "settings-scene-backdrop-off",
                          },
                          {
                            id: "on" as const,
                            label: t(store.locale(), "settings.sceneBackdropOn"),
                            testID: "settings-scene-backdrop-on",
                          },
                        ]}
                      />
                    }
                  />

                  <If when={store.sceneBackdrop().enabled}>
                    {(() => {
                      const pickSceneImage = async (target: "home" | "chat") => {
                        try {
                          const picked = await Picker.pickFiles({
                            multiple: false,
                            maxSize: SCENE_BACKDROP_MAX_PICK_BYTES,
                            filters: [
                              {
                                name: "Images",
                                extensions: ["png", "jpg", "jpeg", "webp", "svg"],
                              },
                            ],
                          });
                          const first = picked?.[0];
                          if (!first?.file) return;
                          const bytes =
                            typeof first.file.bytes === "function"
                              ? await first.file.bytes()
                              : new Uint8Array(await first.file.arrayBuffer());
                          if (!bytes || bytes.byteLength === 0) return;
                          const ext = first.name.split(".").pop()?.toLowerCase() ?? "png";
                          const inferredMime =
                            first.type && first.type.startsWith("image/")
                              ? first.type
                              : ext === "svg"
                                ? "image/svg+xml"
                                : ext === "jpg" || ext === "jpeg"
                                  ? "image/jpeg"
                                  : ext === "webp"
                                    ? "image/webp"
                                    : "image/png";
                          const dataUrl = encodeImageBytesToDataUrl(bytes, inferredMime);
                          if (target === "home") {
                            store.setSceneBackdrop({ homeImage: dataUrl });
                          } else {
                            store.setSceneBackdrop({ chatImage: dataUrl });
                          }
                        } catch {
                          // Ignore cancelled picker or unsupported runtime gracefully
                        }
                      };
                      const activePreset = () => matchSceneBackdropPreset(store.sceneBackdrop());
                      const scrimPercent = () =>
                        Math.round(clampSceneBackdropScrimOpacity(store.sceneBackdrop().scrimOpacity) * 100);

                      return (
                        <View
                          testID="settings-scene-backdrop-controls"
                          style={{
                            gap: 10,
                            paddingLeft: 10,
                            paddingVertical: 6,
                            borderLeftWidth: 2,
                            borderLeftColor: props.palette().lineDefault,
                          }}
                        >
                          {/* 1. Built-in Minimalist Ambient Presets */}
                          <WorkspaceSettingRow
                            testID="settings-row-scene-backdrop-presets"
                            labelTestID="settings-label-scene-backdrop-presets"
                            label={() => t(store.locale(), "settings.sceneBackdropPresetsLabel")}
                            palette={props.palette}
                            control={
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                {SCENE_BACKDROP_PRESETS.map((preset) => {
                                  const selected = () => activePreset() === preset.id;
                                  const labelKey =
                                    preset.id === "mist"
                                      ? "settings.sceneBackdropPresetMist"
                                      : "settings.sceneBackdropPresetContour";
                                  return (
                                    <View
                                      role="button"
                                      testID={`settings-scene-backdrop-preset-${preset.id}`}
                                      onPress={() =>
                                        store.setSceneBackdrop({
                                          enabled: true,
                                          homeImage: preset.homeImage,
                                          chatImage: preset.chatImage,
                                          scrimOpacity: preset.scrimOpacity,
                                        })
                                      }
                                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                      style={{
                                        ...HOVER_TRANSITION,
                                        paddingHorizontal: 10,
                                        paddingVertical: 4,
                                        borderRadius: props.palette().radius.sm,
                                        borderWidth: 1,
                                        borderColor: selected()
                                          ? props.palette().accentBar
                                          : props.palette().lineSubtle,
                                        backgroundColor: selected()
                                          ? props.palette().accentTint
                                          : props.palette().bgSurface,
                                        cursor: "pointer",
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontFamily: FONT_SANS,
                                          fontSize: fs(11),
                                          fontWeight: selected() ? "700" : "500",
                                          color: selected()
                                            ? props.palette().accentText
                                            : props.palette().textSecondary,
                                        }}
                                      >
                                        {t(store.locale(), labelKey)}
                                      </Text>
                                    </View>
                                  );
                                })}
                              </View>
                            }
                          />

                          {/* 2. Home / Empty-state Image */}
                          <View style={{ gap: 4 }}>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                fontWeight: "600",
                                color: props.palette().textSecondary,
                              }}
                            >
                              {t(store.locale(), "settings.sceneBackdropHomeLabel")}
                            </Text>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                              <Input
                                testID="settings-scene-backdrop-home-input"
                                value={summarizeSceneBackdropPath(store.sceneBackdrop().homeImage)}
                                placeholder={t(store.locale(), "settings.sceneBackdropHomePlaceholder")}
                                onChange={(e) => {
                                  if (e.value.startsWith("preset:")) return;
                                  store.setSceneBackdrop({ homeImage: e.value });
                                }}
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  height: 28,
                                  paddingHorizontal: 8,
                                  borderRadius: props.palette().radius.sm,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineDefault,
                                  backgroundColor: props.palette().bgInput,
                                  color: props.palette().textPrimary,
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                }}
                              />
                              <View
                                role="button"
                                testID="settings-scene-backdrop-home-browse"
                                onPress={() => void pickSceneImage("home")}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  height: 28,
                                  paddingHorizontal: 10,
                                  justifyContent: "center",
                                  borderRadius: props.palette().radius.sm,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  backgroundColor: props.palette().bgInput,
                                  cursor: "pointer",
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(11),
                                    color: props.palette().textPrimary,
                                  }}
                                >
                                  {t(store.locale(), "settings.sceneBackdropBrowse")}
                                </Text>
                              </View>
                              <If when={store.sceneBackdrop().homeImage.length > 0}>
                                <View
                                  role="button"
                                  testID="settings-scene-backdrop-home-clear"
                                  onPress={() => store.setSceneBackdrop({ homeImage: "" })}
                                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                  style={{
                                    ...HOVER_TRANSITION,
                                    height: 28,
                                    paddingHorizontal: 8,
                                    justifyContent: "center",
                                    borderRadius: props.palette().radius.sm,
                                    borderWidth: 1,
                                    borderColor: props.palette().lineSubtle,
                                    backgroundColor: props.palette().bgSurface,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11),
                                      color: props.palette().textMuted,
                                    }}
                                  >
                                    {t(store.locale(), "settings.sceneBackdropClear")}
                                  </Text>
                                </View>
                              </If>
                            </View>
                          </View>

                          {/* 3. Chat Stream Image */}
                          <View style={{ gap: 4 }}>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                fontWeight: "600",
                                color: props.palette().textSecondary,
                              }}
                            >
                              {t(store.locale(), "settings.sceneBackdropChatLabel")}
                            </Text>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                              <Input
                                testID="settings-scene-backdrop-chat-input"
                                value={summarizeSceneBackdropPath(store.sceneBackdrop().chatImage)}
                                placeholder={t(store.locale(), "settings.sceneBackdropChatPlaceholder")}
                                onChange={(e) => {
                                  if (e.value.startsWith("preset:")) return;
                                  store.setSceneBackdrop({ chatImage: e.value });
                                }}
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  height: 28,
                                  paddingHorizontal: 8,
                                  borderRadius: props.palette().radius.sm,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineDefault,
                                  backgroundColor: props.palette().bgInput,
                                  color: props.palette().textPrimary,
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                }}
                              />
                              <View
                                role="button"
                                testID="settings-scene-backdrop-chat-browse"
                                onPress={() => void pickSceneImage("chat")}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  height: 28,
                                  paddingHorizontal: 10,
                                  justifyContent: "center",
                                  borderRadius: props.palette().radius.sm,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  backgroundColor: props.palette().bgInput,
                                  cursor: "pointer",
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(11),
                                    color: props.palette().textPrimary,
                                  }}
                                >
                                  {t(store.locale(), "settings.sceneBackdropBrowse")}
                                </Text>
                              </View>
                              <If when={store.sceneBackdrop().chatImage.length > 0}>
                                <View
                                  role="button"
                                  testID="settings-scene-backdrop-chat-clear"
                                  onPress={() => store.setSceneBackdrop({ chatImage: "" })}
                                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                  style={{
                                    ...HOVER_TRANSITION,
                                    height: 28,
                                    paddingHorizontal: 8,
                                    justifyContent: "center",
                                    borderRadius: props.palette().radius.sm,
                                    borderWidth: 1,
                                    borderColor: props.palette().lineSubtle,
                                    backgroundColor: props.palette().bgSurface,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11),
                                      color: props.palette().textMuted,
                                    }}
                                  >
                                    {t(store.locale(), "settings.sceneBackdropClear")}
                                  </Text>
                                </View>
                              </If>
                            </View>
                          </View>

                          {/* 4. Scrim Opacity (`35% ~ 85%`) */}
                          <WorkspaceSettingRow
                            testID="settings-row-scene-backdrop-scrim"
                            labelTestID="settings-label-scene-backdrop-scrim"
                            label={() => t(store.locale(), "settings.sceneBackdropScrimLabel")}
                            inlineHint={() => `${SCENE_BACKDROP_SCRIM_PERCENT_MIN}%~${SCENE_BACKDROP_SCRIM_PERCENT_MAX}%`}
                            palette={props.palette}
                            control={
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                                  {SCENE_BACKDROP_SCRIM_PRESETS.map((preset) => (
                                    <View
                                      role="button"
                                      testID={`settings-scene-backdrop-scrim-preset-${preset}`}
                                      onPress={() =>
                                        store.setSceneBackdrop({ scrimOpacity: preset / 100 })
                                      }
                                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                      style={{
                                        ...HOVER_TRANSITION,
                                        paddingHorizontal: 6,
                                        paddingVertical: 3,
                                        borderRadius: props.palette().radius.sm,
                                        borderWidth: 1,
                                        borderColor:
                                          scrimPercent() === preset
                                            ? props.palette().accentBar
                                            : props.palette().lineSubtle,
                                        backgroundColor:
                                          scrimPercent() === preset
                                            ? props.palette().accentTint
                                            : props.palette().bgSurface,
                                        cursor: "pointer",
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontFamily: FONT_MONO,
                                          fontSize: fs(10),
                                          fontWeight: scrimPercent() === preset ? "700" : "500",
                                          color:
                                            scrimPercent() === preset
                                              ? props.palette().accentText
                                              : props.palette().textSecondary,
                                          fontVariant: ["tabular-nums"],
                                        }}
                                      >
                                        {`${preset}%`}
                                      </Text>
                                    </View>
                                  ))}
                                </View>
                                <NumericStepper
                                  testID="settings-scene-backdrop-scrim-stepper"
                                  inputTestID="settings-scene-backdrop-scrim-input"
                                  incTestID="settings-scene-backdrop-scrim-inc"
                                  decTestID="settings-scene-backdrop-scrim-dec"
                                  incLabel={() => t(store.locale(), "settings.sceneBackdropScrimInc")}
                                  decLabel={() => t(store.locale(), "settings.sceneBackdropScrimDec")}
                                  value={scrimPercent}
                                  min={SCENE_BACKDROP_SCRIM_PERCENT_MIN}
                                  max={SCENE_BACKDROP_SCRIM_PERCENT_MAX}
                                  maxLength={4}
                                  format={(v) => `${v}%`}
                                  parse={parseSceneBackdropScrimPercentInput}
                                  onChange={(nextPercent) =>
                                    store.setSceneBackdrop({ scrimOpacity: nextPercent / 100 })
                                  }
                                  palette={props.palette}
                                />
                              </View>
                            }
                          />
                        </View>
                      );
                    })()}
                  </If>
                </View>

                {/* Card 2: 交互与发送 (Busy Send Mode · File Link Click Action) */}
                <View testID="settings-ws-card-interaction" style={wsCardStyle()}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(store.locale(), "settings.wsSectionInteraction")}
                  </Text>

                  <WorkspaceSettingRow
                    testID="settings-row-busy-send"
                    labelTestID="settings-label-busy-send"
                    label={() => t(store.locale(), "settings.busySendHeader")}
                    hint={() => t(store.locale(), "settings.busySendHint")}
                    palette={props.palette}
                    control={
                      <SegmentedControl
                        testID="settings-seg-busy-send"
                        value={() => store.settings().defaultBusySendMode}
                        onChange={(m) => store.setDefaultBusySendMode(m)}
                        palette={props.palette}
                        options={() => [
                          { id: "queue" as const, label: t(store.locale(), "settings.busySendQueue"), testID: "settings-busy-send-queue" },
                          { id: "steer" as const, label: t(store.locale(), "settings.busySendSteer"), testID: "settings-busy-send-steer" },
                        ]}
                      />
                    }
                  />

                  <WorkspaceSettingRow
                    testID="settings-row-file-click"
                    labelTestID="settings-label-file-click"
                    label={() => t(store.locale(), "settings.fileClickHeader")}
                    hint={() => t(store.locale(), "settings.fileClickHint")}
                    dividerTop
                    palette={props.palette}
                    control={
                      <SegmentedControl
                        testID="settings-seg-file-click"
                        value={() => store.settings().fileClickAction}
                        onChange={(act) => store.setFileClickAction(act)}
                        palette={props.palette}
                        options={() => [
                          { id: "reveal" as const, label: t(store.locale(), "settings.fileClickReveal"), testID: "settings-file-click-reveal" },
                          { id: "open" as const, label: t(store.locale(), "settings.fileClickOpen"), testID: "settings-file-click-open" },
                        ]}
                      />
                    }
                  />

                  <WorkspaceSettingRow
                    testID="settings-row-close-action"
                    labelTestID="settings-label-close-action"
                    label={() => t(store.locale(), "settings.closeWindowHeader")}
                    hint={() => t(store.locale(), "settings.closeWindowHint")}
                    dividerTop
                    palette={props.palette}
                    control={
                      <SegmentedControl
                        testID="settings-seg-close-action"
                        value={() => store.settings().closeWindowAction}
                        onChange={(act) => store.setCloseWindowAction(act)}
                        palette={props.palette}
                        options={() => [
                          {
                            id: "minimize_to_tray" as const,
                            label: t(store.locale(), "settings.closeWindowMinimizeToTray"),
                            testID: "settings-close-action-tray",
                          },
                          {
                            id: "close_directly" as const,
                            label: t(store.locale(), "settings.closeWindowDirectly"),
                            testID: "settings-close-action-direct",
                          },
                        ]}
                      />
                    }
                  />
                </View>

                {/* Card 3: 会话行为 (Display Name · Show Process Steps) */}
                <View testID="settings-ws-card-session" style={wsCardStyle()}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(store.locale(), "settings.wsSectionSession")}
                  </Text>

                  <WorkspaceSettingRow
                    testID="settings-row-user-name"
                    labelTestID="settings-label-user-name"
                    label={() => t(store.locale(), "settings.userNameHeader")}
                    hint={() => t(store.locale(), "settings.userNameHint")}
                    palette={props.palette}
                    control={
                      <View
                        testID="settings-user-name-box"
                        style={{
                          width: 210,
                          maxWidth: "100%",
                          backgroundColor: props.palette().bgInput,
                          borderWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          borderRadius: props.palette().radius.sm,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                        }}
                      >
                        <Input
                          testID="settings-user-name-input"
                          value={userNameDraft() ?? store.settings().userName}
                          placeholder={t(store.locale(), "settings.userNamePlaceholder")}
                          maxLength={USER_NAME_MAX_LENGTH}
                          submitBehavior="blurAndSubmit"
                          onChange={(e) => userNameDraft.set(e.value)}
                          onSubmit={commitUserName}
                          onBlur={commitUserName}
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(12),
                            color: props.palette().textPrimary,
                            placeholderColor: props.palette().textFaint,
                            minHeight: 18,
                            borderWidth: 0,
                          }}
                        />
                      </View>
                    }
                  />

                  <WorkspaceSettingRow
                    testID="settings-row-show-process"
                    labelTestID="settings-label-show-process"
                    label={() => t(store.locale(), "settings.showProcessHeader")}
                    hint={() => t(store.locale(), "settings.showProcessHint")}
                    dividerTop
                    palette={props.palette}
                    control={
                      <SegmentedControl<"off" | "on">
                        testID="settings-show-process-toggle"
                        value={() => (store.settings().showProcessInChat ? "on" : "off")}
                        onChange={(v) => {
                          const next = v === "on";
                          if (next !== store.settings().showProcessInChat) {
                            store.setShowProcessInChat(next);
                          }
                        }}
                        palette={props.palette}
                        options={() => [
                          { id: "off" as const, label: t(store.locale(), "settings.showProcessOff"), testID: "settings-show-process-off" },
                          { id: "on" as const, label: t(store.locale(), "settings.showProcessOn"), testID: "settings-show-process-on" },
                        ]}
                      />
                    }
                  />

                  <WorkspaceSettingRow
                    testID="settings-row-diff-stat-display"
                    labelTestID="settings-label-diff-stat-display"
                    label={() => t(store.locale(), "settings.diffStatDisplayHeader")}
                    hint={() => t(store.locale(), "settings.diffStatDisplayHint")}
                    dividerTop
                    palette={props.palette}
                    control={
                      <SegmentedControl<DiffStatDisplayMode>
                        testID="settings-seg-diff-stat-display"
                        value={() => store.settings().diffStatDisplay}
                        onChange={(mode) => store.setDiffStatDisplay(mode)}
                        palette={props.palette}
                        options={() => [
                          {
                            id: "hidden" as const,
                            label: t(store.locale(), "settings.diffStatDisplayHidden"),
                            testID: "settings-diff-stat-hidden",
                          },
                          {
                            id: "card" as const,
                            label: t(store.locale(), "settings.diffStatDisplayCard"),
                            testID: "settings-diff-stat-card",
                          },
                          {
                            id: "branch" as const,
                            label: t(store.locale(), "settings.diffStatDisplayBranch"),
                            testID: "settings-diff-stat-branch",
                          },
                        ]}
                      />
                    }
                  />
                </View>

                {/* Card 4: 护栏与工作区 (Permission Policy · Preferred IDE · Budget · Warmup Untracked Files) */}
                <View testID="settings-ws-card-guardrails" style={wsCardStyle()}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(store.locale(), "settings.wsSectionGuardrails")}
                  </Text>

                  {/* Default Permission Policy */}
                  <WorkspaceSettingRow
                    testID="settings-row-permission"
                    labelTestID="settings-label-permission"
                    label={() => t(store.locale(), "settings.guardrailsPermLabel")}
                    hint={() => t(store.locale(), activePermOpt().descKey)}
                    palette={props.palette}
                    control={
                      <SegmentedControl
                        testID="settings-seg-permission"
                        value={() => store.settings().guardrails.defaultPermissionPolicy}
                        onChange={(p) => store.updateGuardrails({ defaultPermissionPolicy: p })}
                        palette={props.palette}
                        options={() =>
                          PERMISSION_OPTIONS.map((o) => ({
                            id: o.id,
                            label: t(store.locale(), o.labelKey),
                            testID: `guardrail-perm-${o.id}`,
                          }))
                        }
                      />
                    }
                  />

                  {/* Preferred External IDE */}
                  <WorkspaceSettingRow
                    testID="settings-row-ide"
                    labelTestID="settings-label-ide"
                    label={() => t(store.locale(), "settings.guardrailsIdeHeader")}
                    dividerTop
                    palette={props.palette}
                    control={
                      <SegmentedControl
                        testID="settings-seg-ide"
                        value={() => store.settings().guardrails.preferredIde}
                        onChange={(ide) => store.updateGuardrails({ preferredIde: ide })}
                        palette={props.palette}
                        options={() =>
                          IDE_OPTIONS.map((ide) => ({
                            id: ide,
                            label: IDE_DISPLAY_NAME[ide],
                            testID: `guardrail-ide-${ide}`,
                          }))
                        }
                      />
                    }
                  />

                  {/* Worktree Warmup Untracked Files */}
                  <View
                    style={{
                      gap: 6,
                      paddingTop: SPACE[2],
                      borderTopWidth: 1,
                      borderTopColor: props.palette().lineSubtle,
                    }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
                      {t(store.locale(), "settings.guardrailsCopyHeader")}
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                      <Each of={store.settings().guardrails.copyUntrackedFiles} key={(f) => f}>
                        {(file) => (
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 6,
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              borderRadius: props.palette().radius.sm,
                              borderWidth: 1,
                              borderColor: props.palette().lineSubtle,
                              backgroundColor: chrome().chipBg,
                            }}
                          >
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textPrimary }}>
                              {file()}
                            </Text>
                            <View role="button" onPress={() => removeUntrackedFile(file())} style={{ cursor: "pointer" }}>
                              <SolarIcon name="close" size={10} color={props.palette().textSecondary} />
                            </View>
                          </View>
                        )}
                      </Each>
                    </View>

                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View
                        style={{
                          flex: 1,
                          backgroundColor: props.palette().bgInput,
                          borderWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          borderRadius: props.palette().radius.sm,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                        }}
                      >
                        <Input
                          value={newCopyFile()}
                          placeholder={t(store.locale(), "settings.copyUntrackedPlaceholder")}
                          submitBehavior="submit"
                          onChange={(e) => newCopyFile.set(e.value)}
                          onSubmit={addUntrackedFile}
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(12),
                            color: props.palette().textPrimary,
                            placeholderColor: props.palette().textFaint,
                            minHeight: 18,
                            borderWidth: 0,
                          }}
                        />
                      </View>
                      <View
                        role="button"
                        onPress={addUntrackedFile}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 9,
                          paddingVertical: 5,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          backgroundColor: chrome().chipBg,
                          cursor: "pointer",
                        }}
                      >
                        <SolarIcon name="plus" size={11} color={props.palette().textSecondary} />
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                          {t(store.locale(), "common.add")}
                        </Text>
                      </View>
                    </View>
                  </View>
                </View>
              </View>
            );
          })()
        ) : slotTab === "mcp" ? (
          <SettingsMcpTab store={store} palette={props.palette} />
        ) : slotTab === "remote" ? (
          <SettingsRemoteTab store={store} palette={props.palette} />
        ) : slotTab === "fastsh" ? (
          <View testID="settings-tools-tab" style={{ gap: 12 }}>
            <SettingsFastshCard store={store} palette={props.palette} />
            <SettingsCargoToolCard store={store} palette={props.palette} />
            <SettingsCustomToolsSection store={store} palette={props.palette} />
          </View>
        ) : slotTab === "plugins" && props.pluginManager ? (
          <SettingsPluginsTab store={store} palette={props.palette} manager={props.pluginManager} />
        ) : slotTab === "about" ? (
          <SettingsAboutTab store={store} palette={props.palette} themeMode={props.themeMode} />
        ) : null}
      </Scroll>
          )
        }
      />
    </View>
  );
}

/**
 * Unified compact setting row: left label + right compact control on one horizontal row
 * (wrapping gracefully on narrow panes without overlap/overflow), with optional muted helper text below.
 */
function WorkspaceSettingRow(props: {
  testID?: string;
  labelTestID?: string;
  hintTestID?: string;
  label: () => string;
  inlineHint?: () => string;
  hint?: () => string;
  dividerTop?: boolean;
  palette: () => NordPalette;
  control: JSX.Element;
}) {
  const topBorder = () =>
    props.dividerTop
      ? {
          paddingTop: SPACE[2],
          borderTopWidth: 1,
          borderTopColor: props.palette().lineSubtle,
        }
      : {};
  const labelNode = props.inlineHint ? (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        columnGap: 6,
        rowGap: 2,
        flex: 1,
        minWidth: 0,
      }}
    >
      <Text
        testID={props.labelTestID}
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(12),
          color: props.palette().textSecondary,
          flexShrink: 0,
        }}
      >
        {props.label()}
      </Text>
      <Text
        testID={props.hintTestID}
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(11),
          color: props.palette().textMuted,
          flexShrink: 1,
          minWidth: 0,
        }}
      >
        {props.inlineHint()}
      </Text>
    </View>
  ) : (
    <Text
      testID={props.labelTestID}
      style={{
        fontFamily: FONT_SANS,
        fontSize: fs(12),
        color: props.palette().textSecondary,
        flexShrink: 1,
        minWidth: 0,
      }}
    >
      {props.label()}
    </Text>
  );
  if (!props.hint) {
    return (
      <View
        testID={props.testID}
        style={{
          ...topBorder(),
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          columnGap: 10,
          rowGap: 6,
        }}
      >
        {labelNode}
        {props.control}
      </View>
    );
  }
  return (
    <View testID={props.testID} style={{ ...topBorder(), gap: 5 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          columnGap: 10,
          rowGap: 6,
        }}
      >
        {labelNode}
        {props.control}
      </View>
      <Text testID={props.hintTestID} style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
        {props.hint()}
      </Text>
    </View>
  );
}
