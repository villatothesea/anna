import { cleanup, createAnimatedValue, effect, signal, Text, untracked, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { HOVER_TRANSITION, isAppMotionReduced } from "../../theme/motion";
import { FONT_MONO, FONT_SANS, fs, lh, type NordPalette } from "../../theme/nord";
import { SolarIcon, type SolarIconName } from "../Icons";

// ============================================================================
// Pure Native Declarative UI Layout Prototype Renderer (`anna-ui` JSON Spec)
// Directly consumes ANNA's live `palette()` (mode, accent, radius, shadows)
// with clickable state switching & native GPU transitions (zero WebView / zero rAF).
// ============================================================================

export type UiNodeType =
  | "row"
  | "col"
  | "stack"
  | "overlay"
  | "rail"
  | "sidebar"
  | "card"
  | "tabs"
  | "button"
  | "pill"
  | "text"
  | "badge"
  | "divider"
  | "spacer";

export type UiStatePrimitive = string | number | boolean;
export type UiStateRecord = Record<string, UiStatePrimitive>;

export interface UiCondition {
  key: string;
  equals?: UiStatePrimitive;
  notEquals?: UiStatePrimitive;
}

export interface UiAction {
  set?: string;
  value?: UiStatePrimitive;
  toggle?: string;
}

export interface UiItemSpec {
  id: string;
  label?: string;
  icon?: string;
  badge?: string;
}

export interface UiPreviewNode {
  type: UiNodeType;
  id?: string;
  testID?: string;
  label?: string;
  text?: string;
  sublabel?: string;
  icon?: string;
  variant?:
    | "surface"
    | "card"
    | "elevated"
    | "accent"
    | "focus"
    | "muted"
    | "outline"
    | "ghost"
    | "transparent";
  tone?: "default" | "secondary" | "muted" | "accent" | "green" | "amber" | "red" | "inverse";
  radius?: "none" | "sm" | "md" | "lg" | "pill" | number;
  border?: boolean;
  shadow?: boolean;
  width?: number | string;
  height?: number | string;
  minWidth?: number;
  minHeight?: number;
  flex?: number;
  gap?: number;
  padding?: number;
  paddingX?: number;
  paddingY?: number;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  marginLeft?: number;
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
  align?: "flex-start" | "center" | "flex-end" | "stretch";
  justify?: "flex-start" | "center" | "flex-end" | "space-between" | "space-around";
  position?: "relative" | "absolute";
  top?: number;
  left?: number;
  right?: number;
  bottom?: number;
  zIndex?: number;
  fontSize?: number;
  weight?: "400" | "500" | "600" | "700";
  mono?: boolean;
  orientation?: "vertical" | "horizontal";
  bindState?: string;
  items?: UiItemSpec[];
  pages?: Record<string, UiPreviewNode>;
  transition?: "vertical" | "horizontal" | "fade" | "none";
  action?: UiAction;
  onPress?: UiAction;
  activeWhen?: UiCondition;
  visibleWhen?: UiCondition;
  children?: UiPreviewNode[];
}

export interface UiPreviewSpec {
  title?: string;
  height?: number;
  state?: UiStateRecord;
  root: UiPreviewNode;
}

export type UiPreviewParseResult =
  | { status: "ok"; spec: UiPreviewSpec }
  | { status: "streaming"; spec: null }
  | { status: "error"; spec: null; error: string };

const KNOWN_SOLAR_ICONS = new Set<string>([
  "settings",
  "sun",
  "moon",
  "folder-tree",
  "folder",
  "file-code",
  "file-text",
  "image",
  "terminal",
  "external-link",
  "download",
  "close",
  "refresh",
  "bolt-off",
  "bolt",
  "clock",
  "play",
  "stop",
  "diff",
  "fork",
  "trash",
  "plus",
  "send",
  "chevron-up",
  "chevron-right",
  "chevron-down",
  "more-horizontal",
  "star",
  "star-filled",
  "arrow-left",
  "arrow-up",
  "sidebar-right",
  "globe",
  "palm-tree",
  "briefing",
  "briefing-filled",
  "memory",
  "chat",
  "paperclip",
  "calendar",
  "audit",
  "box",
  "archive",
  "check",
  "check-circle",
  "check-square",
  "record-circle",
  "circle-outline",
  "square-outline",
  "danger-triangle",
  "at-sign",
  "arrow-right",
  "minimize",
  "maximize",
  "expand",
  "restore",
  "pin",
  "pin-filled",
  "widget",
  "edit",
  "fold-all",
  "unfold-all",
  "skills",
  "tuning",
  "users-group",
  "shield-check",
]);

const VALID_NODE_TYPES = new Set<string>([
  "row",
  "col",
  "stack",
  "overlay",
  "rail",
  "sidebar",
  "card",
  "tabs",
  "button",
  "pill",
  "text",
  "badge",
  "divider",
  "spacer",
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function resolveSolarIcon(name: string | undefined): SolarIconName | null {
  if (!name) return null;
  const clean = name.trim().toLowerCase();
  if (KNOWN_SOLAR_ICONS.has(clean)) return clean as SolarIconName;
  // Friendly semantic aliases
  const alias: Record<string, SolarIconName> = {
    users: "users-group",
    team: "users-group",
    roles: "users-group",
    shield: "shield-check",
    security: "shield-check",
    sliders: "tuning",
    global: "tuning",
    projects: "folder",
  };
  return alias[clean] ?? null;
}

function normalizeNode(raw: unknown): UiPreviewNode | null {
  if (!isPlainObject(raw)) return null;
  const typeRaw = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
  if (!VALID_NODE_TYPES.has(typeRaw)) return null;

  const node: UiPreviewNode = { ...(raw as unknown as UiPreviewNode), type: typeRaw as UiNodeType };
  if (Array.isArray(raw.children)) {
    node.children = raw.children.map(normalizeNode).filter((n): n is UiPreviewNode => n !== null);
  }
  if (isPlainObject(raw.pages)) {
    const pages: Record<string, UiPreviewNode> = {};
    for (const [k, v] of Object.entries(raw.pages)) {
      const child = normalizeNode(v);
      if (child) pages[k] = child;
    }
    node.pages = pages;
  }
  return node;
}

/**
 * Parses an `anna-ui` JSON prototype specification.
 * While `streaming` is true and JSON is still incomplete, returns `{ status: "streaming" }` so the card
 * renders a calm placeholder instead of flashing a syntax error mid-stream.
 */
export function parseUiPreviewSpec(source: string, streaming = false): UiPreviewParseResult {
  const trimmed = source.trim();
  if (!trimmed) {
    return streaming
      ? { status: "streaming", spec: null }
      : { status: "error", spec: null, error: "Empty anna-ui specification" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    if (streaming) {
      return { status: "streaming", spec: null };
    }
    return {
      status: "error",
      spec: null,
      error: err instanceof Error ? err.message : "Invalid JSON",
    };
  }

  if (!isPlainObject(parsed)) {
    return { status: "error", spec: null, error: "Root anna-ui value must be a JSON object" };
  }

  // Allow either `{ title, state, root: { type: ... } }` OR a direct node `{ type: "row", ... }`
  const rawRoot = isPlainObject(parsed.root) ? parsed.root : parsed;
  const root = normalizeNode(rawRoot);
  if (!root) {
    return {
      status: "error",
      spec: null,
      error: "Missing valid root node (expected `type`: row/col/stack/overlay/card/...)",
    };
  }

  const state: UiStateRecord = {};
  if (isPlainObject(parsed.state)) {
    for (const [k, v] of Object.entries(parsed.state)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        state[k] = v;
      }
    }
  }

  const title = typeof parsed.title === "string" ? parsed.title.trim() : undefined;
  const height =
    typeof parsed.height === "number" && Number.isFinite(parsed.height) && parsed.height >= 120
      ? Math.min(640, Math.round(parsed.height))
      : undefined;

  return {
    status: "ok",
    spec: { title, height, state, root },
  };
}

function resolveRadius(r: UiPreviewNode["radius"], p: NordPalette): number | undefined {
  if (r === undefined) return undefined;
  if (typeof r === "number") return p.cornerRadius === 0 ? 0 : Math.max(0, r);
  if (r === "none") return 0;
  if (r === "sm") return p.radius.sm;
  if (r === "md") return p.radius.md;
  if (r === "lg") return p.radius.lg;
  if (r === "pill") return p.radius.pill;
  return p.radius.md;
}

function resolveToneColor(tone: UiPreviewNode["tone"], p: NordPalette, fallback: string): string {
  switch (tone) {
    case "secondary":
      return p.textSecondary;
    case "muted":
      return p.textMuted;
    case "accent":
      return p.accentText;
    case "green":
      return p.greenText;
    case "amber":
      return p.amberText;
    case "red":
      return p.redText;
    case "inverse":
      return p.accentFg;
    case "default":
      return p.textPrimary;
    default:
      return fallback;
  }
}

function resolveVariantStyle(variant: UiPreviewNode["variant"], p: NordPalette): ViewStyle {
  switch (variant) {
    case "card":
      return {
        backgroundColor: p.bgFloatingPane,
        borderWidth: 1,
        borderColor: p.lineDefault,
      };
    case "elevated":
      return {
        backgroundColor: p.bgElevated,
        borderWidth: 1,
        borderColor: p.lineDefault,
        boxShadow: p.shadowCard,
      };
    case "surface":
      return {
        backgroundColor: p.bgSurface,
        borderWidth: 1,
        borderColor: p.lineSubtle,
      };
    case "accent":
      return {
        backgroundColor: p.accent,
      };
    case "focus":
      return {
        backgroundColor: p.mode === "light" ? p.focusBg : p.bgInput,
        boxShadow: p.shadowFloatingPane,
      };
    case "muted":
      return {
        backgroundColor: p.bgInput,
      };
    case "outline":
      return {
        backgroundColor: "transparent",
        borderWidth: 1,
        borderColor: p.lineDefault,
      };
    case "ghost":
    case "transparent":
      return {
        backgroundColor: "transparent",
      };
    default:
      return {};
  }
}

function evalCondition(cond: UiCondition | undefined, state: UiStateRecord): boolean {
  if (!cond) return true;
  const val = state[cond.key];
  if (cond.equals !== undefined) return val === cond.equals;
  if (cond.notEquals !== undefined) return val !== cond.notEquals;
  return Boolean(val);
}

/**
 * Animated page container for `anna-ui` stateful `pages` switching using native GPUI `createAnimatedValue`
 * (zero `requestAnimationFrame`, zero layout thrashing, respects `isAppMotionReduced()`).
 */
function UiPreviewAnimatedPage(props: {
  pageKey: () => string;
  order: readonly string[];
  mode: "vertical" | "horizontal" | "fade" | "none";
  renderPage: (key: string) => JSX.Element | null;
}) {
  const tx = createAnimatedValue(0);
  const ty = createAnimatedValue(0);
  const op = createAnimatedValue(1);
  let prevKey = untracked(props.pageKey);

  cleanup(() => {
    void tx.stop();
    void ty.stop();
    void op.stop();
  });

  effect(() => {
    const nextKey = props.pageKey();
    if (nextKey === prevKey) return;
    const prevIdx = props.order.indexOf(prevKey);
    const nextIdx = props.order.indexOf(nextKey);
    const dir = prevIdx >= 0 && nextIdx >= 0 && nextIdx < prevIdx ? -1 : 1;
    prevKey = nextKey;

    untracked(() => {
      void tx.stop();
      void ty.stop();
      void op.stop();
      if (isAppMotionReduced() || props.mode === "none") {
        tx.set(0);
        ty.set(0);
        op.set(1);
        return;
      }
      const timing = { duration: 190, easing: [0.22, 1, 0.36, 1] as [number, number, number, number] };
      if (props.mode === "vertical") {
        ty.set(dir * 16);
        op.set(0);
        void ty.keyframes([dir * 16, 0], timing);
        void op.keyframes([0, 1], { duration: 170, easing: timing.easing });
      } else if (props.mode === "horizontal") {
        tx.set(dir * 18);
        op.set(0);
        void tx.keyframes([dir * 18, 0], timing);
        void op.keyframes([0, 1], { duration: 170, easing: timing.easing });
      } else {
        op.set(0);
        void op.keyframes([0, 1], { duration: 160, easing: timing.easing });
      }
    });
  });

  return (
    <View
      testID="anna-ui-animated-page"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        opacity: op,
        transform: [{ translateX: tx }, { translateY: ty }],
      }}
    >
      {props.renderPage(props.pageKey())}
    </View>
  );
}

export interface UiPreviewRendererProps {
  spec: () => UiPreviewSpec;
  palette: () => NordPalette;
  fullscreen?: boolean;
}

/**
 * Interactive declarative UI layout preview rendered with native `nsh` `<View>` & `<Text>` primitives
 * directly consuming ANNA's active theme `palette`.
 */
export function UiPreviewRenderer(props: UiPreviewRendererProps) {
  const uiState = signal<UiStateRecord>({ ...(untracked(props.spec).state ?? {}) });

  // Reset initial state cleanly if the spec object changes (e.g. edited source)
  let lastSpecRef = untracked(props.spec);
  effect(() => {
    const nextSpec = props.spec();
    if (nextSpec !== lastSpecRef) {
      lastSpecRef = nextSpec;
      uiState.set({ ...(nextSpec.state ?? {}) });
    }
  });

  const runAction = (act: UiAction | undefined) => {
    if (!act) return;
    if (act.set !== undefined) {
      uiState.update((cur) => ({ ...cur, [act.set!]: act.value ?? true }));
    } else if (act.toggle !== undefined) {
      uiState.update((cur) => ({ ...cur, [act.toggle!]: !cur[act.toggle!] }));
    }
  };

  const applyBaseLayout = (node: UiPreviewNode, p: NordPalette): ViewStyle => {
    const st: ViewStyle = {
      ...resolveVariantStyle(node.variant, p),
    };
    if (node.width !== undefined) st.width = node.width as ViewStyle["width"];
    if (node.height !== undefined) st.height = node.height as ViewStyle["height"];
    if (node.minWidth !== undefined) st.minWidth = node.minWidth;
    if (node.minHeight !== undefined) st.minHeight = node.minHeight;
    if (node.flex !== undefined) st.flex = node.flex;
    if (node.gap !== undefined) st.gap = node.gap;
    if (node.padding !== undefined) st.padding = node.padding;
    if (node.paddingX !== undefined) st.paddingHorizontal = node.paddingX;
    if (node.paddingY !== undefined) st.paddingVertical = node.paddingY;
    if (node.paddingLeft !== undefined) st.paddingLeft = node.paddingLeft;
    if (node.paddingRight !== undefined) st.paddingRight = node.paddingRight;
    if (node.paddingTop !== undefined) st.paddingTop = node.paddingTop;
    if (node.paddingBottom !== undefined) st.paddingBottom = node.paddingBottom;
    if (node.marginLeft !== undefined) st.marginLeft = node.marginLeft;
    if (node.marginTop !== undefined) st.marginTop = node.marginTop;
    if (node.marginRight !== undefined) st.marginRight = node.marginRight;
    if (node.marginBottom !== undefined) st.marginBottom = node.marginBottom;
    if (node.align) st.alignItems = node.align;
    if (node.justify) st.justifyContent = node.justify;
    if (node.position) st.position = node.position;
    if (node.top !== undefined) st.top = node.top;
    if (node.left !== undefined) st.left = node.left;
    if (node.right !== undefined) st.right = node.right;
    if (node.bottom !== undefined) st.bottom = node.bottom;
    if (node.zIndex !== undefined) st.zIndex = node.zIndex;
    const rad = resolveRadius(node.radius, p);
    if (rad !== undefined) st.borderRadius = rad;
    if (node.border === true) {
      st.borderWidth = 1;
      st.borderColor = p.lineDefault;
    } else if (node.border === false) {
      st.borderWidth = 0;
    }
    if (node.shadow) {
      st.boxShadow = p.shadowCard;
    }
    return st;
  };

  const renderNode = (node: UiPreviewNode, depth = 0): JSX.Element | null => {
    if (depth > 16) return null;
    if (node.visibleWhen && !evalCondition(node.visibleWhen, uiState())) {
      return null;
    }

    const p = () => props.palette();
    const tid = node.testID ?? (node.id ? `anna-ui-${node.id}` : undefined);
    const act = node.onPress ?? node.action;

    if (node.type === "spacer") {
      return (
        <View
          testID={tid}
          style={{
            flex: node.flex ?? 1,
            width: node.width as ViewStyle["width"],
            height: node.height as ViewStyle["height"],
          }}
        />
      );
    }

    if (node.type === "divider") {
      const vertical = node.orientation === "vertical";
      return (
        <View
          testID={tid}
          style={{
            width: vertical ? 1 : "100%",
            height: vertical ? "100%" : 1,
            backgroundColor: p().lineSubtle,
            flexShrink: 0,
          }}
        />
      );
    }

    if (node.type === "text") {
      return (
        <Text
          testID={tid}
          style={{
            fontFamily: node.mono ? FONT_MONO : FONT_SANS,
            fontSize: fs(node.fontSize ?? 12),
            lineHeight: lh((node.fontSize ?? 12) + 5),
            fontWeight: node.weight ?? "400",
            color: resolveToneColor(node.tone, p(), p().textPrimary),
          }}
        >
          {node.text ?? node.label ?? ""}
        </Text>
      );
    }

    if (node.type === "badge" || node.type === "pill") {
      const active = () => (node.activeWhen ? evalCondition(node.activeWhen, uiState()) : false);
      const isPill = node.type === "pill";
      const iconName = resolveSolarIcon(node.icon);
      return (
        <View
          role={act ? "button" : undefined}
          testID={tid}
          accessibilityState={node.activeWhen ? { selected: active() } : undefined}
          onPress={act ? () => runAction(act) : undefined}
          hoverStyle={act ? { backgroundColor: p().bgHover } : undefined}
          style={{
            ...HOVER_TRANSITION,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
            alignSelf: "flex-start",
            paddingHorizontal: isPill ? 10 : 7,
            paddingVertical: isPill ? 4 : 2,
            borderRadius: resolveRadius(node.radius, p()) ?? (isPill ? p().radius.pill : p().radius.sm),
            borderWidth: 1,
            borderColor: active() ? p().accent : p().lineSubtle,
            backgroundColor: active()
              ? p().accent
              : node.variant
                ? resolveVariantStyle(node.variant, p()).backgroundColor
                : p().bgSurface,
            cursor: act ? "pointer" : undefined,
          }}
        >
          {iconName ? (
            <SolarIcon
              name={iconName}
              size={12}
              color={active() ? p().accentFg : resolveToneColor(node.tone, p(), p().textSecondary)}
            />
          ) : null}
          <Text
            style={{
              fontFamily: node.mono ? FONT_MONO : FONT_SANS,
              fontSize: fs(node.fontSize ?? (isPill ? 11.5 : 10.5)),
              fontWeight: active() ? "600" : (node.weight ?? "500"),
              color: active()
                ? p().accentFg
                : resolveToneColor(node.tone, p(), p().textSecondary),
              numberOfLines: 1,
            }}
          >
            {node.label ?? node.text ?? ""}
          </Text>
        </View>
      );
    }

    if (node.type === "button") {
      const active = () => (node.activeWhen ? evalCondition(node.activeWhen, uiState()) : false);
      const isAccent = () => node.variant === "accent" || active();
      const iconName = resolveSolarIcon(node.icon);
      return (
        <View
          role="button"
          testID={tid}
          accessibilityState={node.activeWhen ? { selected: active() } : undefined}
          onPress={() => runAction(act)}
          hoverStyle={{ opacity: 0.9 }}
          style={{
            ...HOVER_TRANSITION,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            alignSelf: "flex-start",
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: resolveRadius(node.radius, p()) ?? p().radius.sm,
            borderWidth: isAccent() ? 0 : 1,
            borderColor: p().lineDefault,
            backgroundColor: isAccent() ? p().accent : p().bgSurface,
            cursor: "pointer",
            ...applyBaseLayout(node, p()),
          }}
        >
          {iconName ? (
            <SolarIcon
              name={iconName}
              size={13}
              color={isAccent() ? p().accentFg : p().textPrimary}
            />
          ) : null}
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(node.fontSize ?? 11.5),
              fontWeight: "600",
              color: isAccent() ? p().accentFg : p().textPrimary,
              numberOfLines: 1,
            }}
          >
            {node.label ?? node.text ?? "Button"}
          </Text>
        </View>
      );
    }

    if (node.type === "rail" || node.type === "tabs" || node.type === "sidebar") {
      const items = node.items ?? [];
      const stateKey = node.bindState ?? "tab";
      const isVertical =
        node.orientation === "vertical" || node.type === "rail" || node.type === "sidebar";
      const isFocusRail = node.type === "rail" || node.variant === "focus";
      const activeId = () => {
        const v = uiState()[stateKey];
        if (typeof v === "string" && items.some((it) => it.id === v)) return v;
        return items[0]?.id ?? "";
      };
      const railRadius = () => resolveRadius(node.radius, p()) ?? p().radius.lg;

      return (
        <View
          testID={tid}
          role="tablist"
          style={{
            flexDirection: isVertical ? "column" : "row",
            alignItems: isVertical ? "stretch" : "center",
            gap: node.gap ?? (node.type === "rail" ? 0 : 3),
            padding: node.padding ?? (node.type === "rail" ? 0 : 3),
            borderRadius: railRadius(),
            backgroundColor: isFocusRail
              ? p().mode === "light"
                ? p().focusBg
                : p().bgInput
              : p().bgInput,
            borderWidth: isFocusRail ? 0 : 1,
            borderColor: p().lineSubtle,
            boxShadow: isFocusRail ? p().shadowFloatingPane : undefined,
            ...applyBaseLayout(node, p()),
          }}
        >
          {items.map((item) => {
            const isActive = () => activeId() === item.id;
            const iconName = resolveSolarIcon(item.icon);
            const isIconOnly = Boolean(iconName && !item.label);
            return (
              <View
                role="tab"
                testID={`anna-ui-item-${item.id}`}
                accessibilityLabel={item.label ?? item.id}
                accessibilityState={{ selected: isActive() }}
                onPress={() => uiState.update((cur) => ({ ...cur, [stateKey]: item.id }))}
                hoverStyle={
                  isActive()
                    ? undefined
                    : {
                        backgroundColor: isFocusRail
                          ? p().mode === "light"
                            ? "rgba(255, 255, 255, 0.12)"
                            : p().bgHover
                          : p().bgHover,
                      }
                }
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: node.type === "sidebar" ? "flex-start" : "center",
                  gap: 6,
                  width: isIconOnly ? (typeof node.width === "number" ? node.width : 40) : undefined,
                  height: isIconOnly ? (typeof node.width === "number" ? node.width : 40) : undefined,
                  paddingHorizontal: isIconOnly ? 0 : 10,
                  paddingVertical: isIconOnly ? 0 : 6,
                  borderRadius: railRadius(),
                  backgroundColor: isActive() ? p().accent : "transparent",
                  cursor: "pointer",
                }}
              >
                {iconName ? (
                  <SolarIcon
                    name={iconName}
                    size={isIconOnly ? 16 : 13}
                    color={
                      isActive()
                        ? p().accentFg
                        : isFocusRail && p().mode === "light"
                          ? p().focusSub
                          : p().textMuted
                    }
                  />
                ) : null}
                {item.label ? (
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      fontWeight: isActive() ? "600" : "500",
                      color: isActive()
                        ? p().accentFg
                        : isFocusRail && p().mode === "light"
                          ? p().focusSub
                          : p().textSecondary,
                      numberOfLines: 1,
                    }}
                  >
                    {item.label}
                  </Text>
                ) : null}
                {item.badge ? (
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(9.5),
                      color: isActive() ? p().accentFg : p().textMuted,
                    }}
                  >
                    {item.badge}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      );
    }

    // Container nodes: `row`, `col`, `stack`, `overlay`, `card`
    const isCard = node.type === "card";
    const isRow = node.type === "row";
    const isOverlay = node.type === "stack" || node.type === "overlay";
    const containerStyle = (): ViewStyle => ({
      flexDirection: isRow ? "row" : "column",
      position: isOverlay ? "relative" : undefined,
      ...(isCard
        ? {
            backgroundColor: p().bgFloatingPane,
            borderWidth: 1,
            borderColor: p().lineDefault,
            borderRadius: p().radius.md,
            padding: 12,
            gap: 8,
          }
        : { gap: 8 }),
      ...applyBaseLayout(node, p()),
    });

    // Stateful page switcher inside container (`pages` + `bindState`)
    if (node.pages && Object.keys(node.pages).length > 0) {
      const stateKey = node.bindState ?? "tab";
      const pageKeys = Object.keys(node.pages);
      const currentKey = () => {
        const v = uiState()[stateKey];
        if (typeof v === "string" && node.pages![v]) return v;
        return pageKeys[0]!;
      };
      return (
        <View testID={tid} style={containerStyle()}>
          <UiPreviewAnimatedPage
            pageKey={currentKey}
            order={pageKeys}
            mode={node.transition ?? "vertical"}
            renderPage={(k) => {
              const target = node.pages![k];
              return target ? renderNode(target, depth + 1) : null;
            }}
          />
        </View>
      );
    }

    return (
      <View
        testID={tid}
        role={act ? "button" : undefined}
        onPress={act ? () => runAction(act) : undefined}
        style={containerStyle()}
      >
        {node.label ? (
          <View style={{ gap: 2 }}>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(node.fontSize ?? 12.5),
                fontWeight: node.weight ?? "600",
                color: resolveToneColor(node.tone, p(), p().textPrimary),
              }}
            >
              {node.label}
            </Text>
            {node.sublabel ? (
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: p().textMuted,
                }}
              >
                {node.sublabel}
              </Text>
            ) : null}
          </View>
        ) : null}
        {(node.children ?? []).map((child) => renderNode(child, depth + 1))}
      </View>
    );
  };

  const containerHeight = () => {
    const h = props.spec().height;
    if (props.fullscreen) return Math.max(360, h ?? 420);
    return h;
  };

  return (
    <View
      testID="anna-ui-preview-root"
      style={{
        width: "100%",
        minHeight: containerHeight() ?? 160,
        padding: 12,
        backgroundColor: props.palette().bgBase,
      }}
    >
      {renderNode(props.spec().root, 0)}
    </View>
  );
}
