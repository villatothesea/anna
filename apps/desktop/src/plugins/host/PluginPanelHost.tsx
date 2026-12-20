/**
 * Right-pane plugin surface: the launcher (no plugin selected) and the instance container.
 * The container is a plain full-size `View` (no `<Scroll>` ancestor inside the plugin slot), so a
 * plugin's `<Canvas style={{flex:1}}>` gets the whole panel, the nearest wheel listener and its own
 * `focusable` / `captureKeys` without competing with host scroll views.
 */
import { Canvas, effect, ErrorBoundary, Image, Path2D, Scroll, signal, Text, untracked, View } from "nsh";
import type { Accessor, CanvasRenderingContext2D } from "nsh";
import { t } from "../../i18n";
import type { Locale } from "../../i18n/types";
import { HOVER_TRANSITION } from "../../theme/motion";
import { FONT_MONO, fs, type NordPalette } from "../../theme/nord";
import { SolarIcon, type SolarIconName } from "../../components/Icons";
import { resolveLocalImageSrc } from "../../client/localFs";
import { resolvePluginSvgIconSrc } from "../../../../../packages/shared/src/plugin-protocol";
import type { AnnaPluginIcon, AnnaPluginManifest, AnnaPluginPathIcon, AnnaPluginSvgIcon } from "../sdk/types";
import { joinPath } from "./services";
import type { RegisteredPlugin } from "./registry";
import type { PluginManager } from "./manager";
import type { LiveInstance, PluginRuntime, PluginSurface } from "./runtime";
import { glideScroll } from "../../theme/glideScroll";

const BUILTIN_ICON_MAP: Record<string, SolarIconName> = {
  widget: "widget",
  calendar: "calendar",
  image: "image",
  file: "file-text",
  code: "file-code",
  chart: "audit",
  star: "star",
  globe: "globe",
};

export function pluginDisplayName(manifest: AnnaPluginManifest, locale: Locale): string {
  return manifest.nameI18n?.[locale] ?? manifest.name;
}

export function pluginDescription(manifest: AnnaPluginManifest, locale: Locale): string {
  return manifest.descriptionI18n?.[locale] ?? manifest.description;
}

/** Draws an inline `{kind:"path"}` manifest icon, scaled from its viewBox into a `size` box. */
export function drawPluginPathIcon(
  cx: CanvasRenderingContext2D,
  icon: AnnaPluginPathIcon,
  size: number,
  color: string,
): void {
  const box = icon.viewBox ?? 24;
  const scale = size / box;
  cx.save();
  cx.scale(scale, scale);
  const fill = icon.mode === "fill";
  if (fill) cx.fillStyle = color;
  else {
    cx.strokeStyle = color;
    cx.lineWidth = icon.strokeWidth ?? 1.5;
    cx.lineCap = "round";
    cx.lineJoin = "round";
  }
  for (const d of icon.paths) {
    let path: Path2D;
    try {
      path = new Path2D(d);
    } catch {
      continue;
    }
    if (fill) cx.fill(path);
    else cx.stroke(path);
  }
  cx.restore();
}

export function PluginIcon(props: {
  icon: AnnaPluginIcon;
  size: number;
  color: string;
  themeMode?: "light" | "dark";
  /** Installed plugin directory on disk (used to resolve relative SVG icon paths). */
  directory?: string;
}) {
  const builtin = () => (
    <SolarIcon
      name={props.icon.kind === "builtin" ? (BUILTIN_ICON_MAP[props.icon.name] ?? "widget") : "widget"}
      size={props.size}
      color={props.color}
    />
  );
  return (
    <If when={props.icon.kind === "path" ? (props.icon as AnnaPluginPathIcon) : null} else={
      <If when={props.icon.kind === "svg" ? (props.icon as AnnaPluginSvgIcon) : null} else={builtin()}>
        {(svg) => {
          const resolvedSrc = () => {
            const relOrUri = resolvePluginSvgIconSrc(svg(), props.themeMode ?? "light", props.size);
            if (/^(data:|https?:|file:\/\/|asset:)/i.test(relOrUri)) return relOrUri;
            if (props.directory) return resolveLocalImageSrc(joinPath(props.directory, relOrUri));
            return resolveLocalImageSrc(relOrUri);
          };
          const tint = () => (svg().tintable === false ? undefined : props.color);
          return (
            <Image
              testID="plugin-icon-svg"
              src={resolvedSrc()}
              style={{
                width: props.size,
                height: props.size,
                objectFit: "contain",
                flexShrink: 0,
                pointerEvents: "none",
                ...(tint() ? { tintColor: tint() } : {}),
              }}
            />
          );
        }}
      </If>
    }>
      {(vector) => (
        // Non-interactive wrapper: presses fall through to the TopBar / launcher button.
        <View style={{ width: props.size, height: props.size, flexShrink: 0, pointerEvents: "none" }}>
          <Canvas
            testID="plugin-icon-vector"
            style={{ width: props.size, height: props.size }}
            draw={(cx) => drawPluginPathIcon(cx, vector(), props.size, props.color)}
          />
        </View>
      )}
    </If>
  );
}

export interface PluginPanelHostProps {
  runtime: PluginRuntime;
  /** Lists enabled plugins only when given (else every registered plugin). */
  manager?: PluginManager;
  pluginId: Accessor<string | null>;
  workspaceId: Accessor<string>;
  locale: Accessor<Locale>;
  palette: Accessor<NordPalette>;
  onOpenPlugin: (pluginId: string | null) => void;
}

export function PluginPanelHost(props: PluginPanelHostProps) {
  return (
    <View testID="right-plugin-pane" style={{ flex: 1, minHeight: 0, minWidth: 0, flexDirection: "column" }}>
      <If when={props.pluginId()} else={<PluginLauncher {...props} />}>
        {(id) => <PluginInstanceView {...props} pluginId={id} />}
      </If>
    </View>
  );
}

function badgeFor(entry: RegisteredPlugin, locale: Locale): string {
  if (entry.status === "error") return t(locale, "plugins.errorBadge");
  if (entry.source === "builtin") return t(locale, "plugins.builtinBadge");
  return entry.status === "unloaded" ? t(locale, "plugins.unloadedBadge") : t(locale, "plugins.directoryBadge");
}

function PluginLauncher(props: PluginPanelHostProps) {
  const pal = props.palette;
  const entries = () => (props.manager ? props.manager.enabledPlugins() : props.runtime.registry.list());
  return (
    <Scroll {...glideScroll()} testID="plugin-launcher" style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: 14, gap: 10 }}>
      <View style={{ gap: 4, paddingBottom: 4 }}>
        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "700", color: pal().textPrimary }}>
          {t(props.locale(), "plugins.launcherTitle")}
        </Text>
        <Text style={{ fontSize: fs(11), color: pal().textMuted }}>{t(props.locale(), "plugins.launcherHint")}</Text>
      </View>
      <If when={entries().length === 0}>
        <Text style={{ fontSize: fs(11), color: pal().textMuted }}>{t(props.locale(), "plugins.empty")}</Text>
      </If>
      <Each of={entries()} key={(e) => e.manifest.id}>
        {(entry) => (
          <View
            role="button"
            testID={`plugin-launcher-item-${entry().manifest.id}`}
            accessibilityLabel={pluginDisplayName(entry().manifest, props.locale())}
            onPress={() => props.onOpenPlugin(entry().manifest.id)}
            hoverStyle={{ backgroundColor: pal().bgHover, borderColor: pal().lineStrong }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 10,
              padding: 12,
              borderWidth: 1,
              borderColor: pal().lineSubtle,
              borderRadius: pal().radius.md,
              backgroundColor: pal().bgSurface,
              cursor: "pointer",
            }}
          >
            <View
              style={{
                width: 32,
                height: 32,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: pal().radius.sm,
                backgroundColor:
                  entry().manifest.icon.kind === "svg" ? "transparent" : pal().accentTint,
                flexShrink: 0,
              }}
            >
              <PluginIcon
                icon={entry().manifest.icon}
                size={entry().manifest.icon.kind === "svg" ? 28 : 18}
                color={entry().manifest.icon.kind === "svg" ? pal().textPrimary : pal().accentText}
                themeMode={pal().mode}
                directory={entry().directory}
              />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ fontSize: fs(12), fontWeight: "700", color: pal().textPrimary, numberOfLines: 1, flexShrink: 1 }}>
                  {pluginDisplayName(entry().manifest, props.locale())}
                </Text>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: pal().textFaint }}>v{entry().manifest.version}</Text>
                <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderWidth: 1, borderColor: pal().lineSubtle, borderRadius: pal().radius.sm }}>
                  <Text style={{ fontSize: fs(10), color: entry().status === "error" ? pal().redText : pal().textSecondary }}>
                    {badgeFor(entry(), props.locale())}
                  </Text>
                </View>
              </View>
              <Text style={{ fontSize: fs(11), color: pal().textSecondary, numberOfLines: 2 }}>
                {pluginDescription(entry().manifest, props.locale())}
              </Text>
            </View>
          </View>
        )}
      </Each>
    </Scroll>
  );
}

function PluginInstanceView(props: Omit<PluginPanelHostProps, "pluginId"> & { pluginId: Accessor<string> }) {
  const current = signal<LiveInstance | null>(null);
  const openError = signal<string | null>(null);
  let seq = 0;

  effect(() => {
    const id = props.pluginId();
    const ws = props.workspaceId();
    // Subscribe to the plugin's revision so hot-reloading an updated `.annaplugin` remounts cleanly.
    const _rev = props.runtime.registry.get(id)?.revision ?? "";
    void _rev;
    const mySeq = ++seq;
    untracked(() => {
      openError.set(null);
      current.set(null);
    });
    untracked(() => props.runtime.open(id, ws)).then(
      (li) => {
        if (mySeq === seq) current.set(li);
      },
      (err) => {
        if (mySeq === seq) openError.set(err instanceof Error ? err.message : String(err));
      },
    );
  });

  const status = () => current()?.status() ?? (openError() ? "error" : "loading");
  const errorText = () => openError() ?? current()?.error() ?? "";
  // A keyed single-row list remounts the panel per instance (workspace switch = new instance).
  const ready = () => {
    const li = current();
    return li && li.status() === "ready" && li.instance ? [li] : [];
  };

  return (
    <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
      <If when={status() === "loading"}>
        <View testID="plugin-loading" style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontSize: fs(11), color: props.palette().textMuted }}>{t(props.locale(), "plugins.loading")}</Text>
        </View>
      </If>
      <If when={status() === "error"}>
        <PluginErrorCard
          palette={props.palette}
          title={t(props.locale(), "plugins.failed")}
          message={errorText()}
          actionLabel={t(props.locale(), "plugins.backToLauncher")}
          onAction={() => props.onOpenPlugin(null)}
          testID="plugin-error"
        />
      </If>
      <Each of={ready()}>{(li) => <PluginMount li={li()} runtime={props.runtime} locale={props.locale} palette={props.palette} />}</Each>
    </View>
  );
}

const WINDOW_TEXT = {
  zh: { opened: "已在独立窗口中打开", hint: "插件状态与右栏共享；关闭独立窗口会自动收回到右栏。", dock: "收回到右栏", focus: "聚焦窗口", detach: "在独立窗口中打开" },
  en: { opened: "Opened in a separate window", hint: "State is shared with the right pane; closing the window docks it back.", dock: "Dock to right pane", focus: "Focus window", detach: "Open in a separate window" },
} as const;

/** `WINDOW_TEXT` for the host chrome (RightPane header button labels reuse it). */
export function pluginWindowText(locale: Locale) {
  return WINDOW_TEXT[locale === "en" ? "en" : "zh"];
}

function PluginMount(props: { li: LiveInstance; runtime: PluginRuntime; locale: Accessor<Locale>; palette: Accessor<NordPalette> }) {
  const li = props.li;
  return (
    <If when={li.windowMode() === "window"} else={<PluginPanelSurface li={li} runtime={props.runtime} locale={props.locale} palette={props.palette} surface="dock" />}>
      <PluginWindowPlaceholder li={li} runtime={props.runtime} locale={props.locale} palette={props.palette} />
    </If>
  );
}

/** Right-pane stand-in while the instance's panel lives in its own window. */
function PluginWindowPlaceholder(props: { li: LiveInstance; runtime: PluginRuntime; locale: Accessor<Locale>; palette: Accessor<NordPalette> }) {
  const pal = props.palette;
  const txt = () => pluginWindowText(props.locale());
  const button = (testID: string, label: string, icon: SolarIconName, onPress: () => void, primary: boolean) => (
    <View
      role="button"
      testID={testID}
      accessibilityLabel={label}
      onPress={onPress}
      hoverStyle={{ backgroundColor: pal().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderWidth: 1,
        borderColor: primary ? "transparent" : pal().lineDefault,
        backgroundColor: primary ? pal().accentTint : "transparent",
        borderRadius: pal().radius.sm,
        cursor: "pointer",
      }}
    >
      <SolarIcon name={icon} size={13} color={primary ? pal().accentText : pal().textSecondary} />
      <Text style={{ fontSize: fs(11), fontWeight: "600", color: primary ? pal().accentText : pal().textPrimary }}>{label}</Text>
    </View>
  );
  return (
    <View testID={`plugin-window-placeholder-${props.li.pluginId}`} style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 10 }}>
      <PluginIcon
        icon={props.li.plugin.manifest.icon}
        size={props.li.plugin.manifest.icon.kind === "svg" ? 48 : 22}
        color={props.li.plugin.manifest.icon.kind === "svg" ? pal().textPrimary : pal().textMuted}
        themeMode={pal().mode}
        directory={props.runtime.registry.get(props.li.pluginId)?.directory}
      />
      <Text style={{ fontSize: fs(12), fontWeight: "700", color: pal().textPrimary }}>
        {`${pluginDisplayName(props.li.plugin.manifest, props.locale())} · ${txt().opened}`}
      </Text>
      <Text style={{ fontSize: fs(11), color: pal().textMuted, textAlign: "center", maxWidth: 320 }}>{txt().hint}</Text>
      <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
        {button("plugin-window-dock-btn", txt().dock, "sidebar-right", () => props.runtime.setWindowMode(props.li.key, "docked", { byHost: true }), true)}
        {button("plugin-window-focus-btn", txt().focus, "external-link", () => props.runtime.focusWindow(props.li.key), false)}
      </View>
    </View>
  );
}

/**
 * The plugin's `Panel` inside an error boundary, reporting its content size and visibility for one
 * surface (right pane `dock`, or the detached `window`). Exactly one surface renders a given instance.
 */
export function PluginPanelSurface(props: { li: LiveInstance; runtime: PluginRuntime; locale: Accessor<Locale>; palette: Accessor<NordPalette>; surface: PluginSurface }) {
  const li = props.li;
  const Panel = li.instance!.Panel;
  effect(() => {
    untracked(() => props.runtime.setPanelVisible(li.key, true, props.surface));
    return () => untracked(() => props.runtime.setPanelVisible(li.key, false, props.surface));
  });
  return (
    <View
      testID={props.surface === "dock" ? `plugin-container-${li.pluginId}` : `plugin-window-container-${li.pluginId}`}
      style={{ flex: 1, position: "relative", minHeight: 0, minWidth: 0, overflow: "hidden" }}
      onLayout={(e) => props.runtime.setPanelSize(li.key, { width: e.bounds.size.width, height: e.bounds.size.height })}
    >
      <ErrorBoundary
        fallback={(err, reset) => (
          <PluginErrorCard
            palette={props.palette}
            title={t(props.locale(), "plugins.crashed")}
            message={err instanceof Error ? err.message : String(err)}
            actionLabel={t(props.locale(), "plugins.retry")}
            onAction={reset}
            testID="plugin-crashed"
          />
        )}
      >
        <Panel host={li.host} size={li.size} theme={props.runtime.theme} />
      </ErrorBoundary>
    </View>
  );
}

function PluginErrorCard(props: { palette: Accessor<NordPalette>; title: string; message: string; actionLabel: string; onAction: () => void; testID: string }) {
  const pal = props.palette;
  return (
    <View testID={props.testID} style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 }}>
      <SolarIcon name="danger-triangle" size={20} color={pal().amberText} />
      <Text style={{ fontSize: fs(12), fontWeight: "700", color: pal().textPrimary }}>{props.title}</Text>
      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: pal().textMuted, textAlign: "center", numberOfLines: 4 }}>{props.message}</Text>
      <View
        role="button"
        testID={`${props.testID}-action`}
        onPress={props.onAction}
        hoverStyle={{ backgroundColor: pal().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          marginTop: 4,
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderWidth: 1,
          borderColor: pal().lineDefault,
          borderRadius: pal().radius.sm,
          cursor: "pointer",
        }}
      >
        <Text style={{ fontSize: fs(11), fontWeight: "600", color: pal().textPrimary }}>{props.actionLabel}</Text>
      </View>
    </View>
  );
}
