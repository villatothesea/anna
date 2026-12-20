import { computed, host, mount, signal, Text, View } from "nsh";
import type { BootProgress } from "../client/types";
import type { Locale } from "../i18n";
import {
  getThemePalette,
  type AccentThemeId,
  type CornerStyle,
  type SidebarRailStyle,
  type SurfaceThemeId,
  type ThemeMode,
  type TriRoleThemePresetId,
} from "../theme/nord";
import { BootSplash } from "./BootSplash";

export function BootSplashFixture() {
  const progress = signal<BootProgress>({
    ready: false,
    percent: 12,
    stageKey: "boot.stage.connecting",
    detail: "ws://127.0.0.1:48219/ws",
    error: null,
  });
  const locale = signal<Locale>("zh");
  const mode = signal<ThemeMode>("dark");
  const surface = signal<SurfaceThemeId>("nord");
  const accent = signal<AccentThemeId>("frost");
  const corner = signal<CornerStyle>("sharp");
  const triRolePreset = signal<TriRoleThemePresetId | null>(null);
  const sidebarRailStyle = signal<SidebarRailStyle>("light");
  const splashMounted = signal(true);
  const devMode = signal(false);
  const retryCount = signal(0);
  const enterNowCount = signal(0);

  const palette = computed(() =>
    getThemePalette(mode(), surface(), accent(), corner(), {
      triRolePresetId: triRolePreset(),
      sidebarRailStyle: sidebarRailStyle(),
    }),
  );

  try {
    host.on("boot.setProgress", (data) => {
      if (data && typeof data === "object" && !Array.isArray(data)) {
        progress.set(data as unknown as BootProgress);
      }
    });
    host.on("boot.setLocale", (data) => {
      if (data === "zh" || data === "en") locale.set(data);
    });
    host.on("boot.setDevMode", (data) => {
      if (typeof data === "boolean") devMode.set(data);
    });
    host.on("boot.setTheme", (data) => {
      if (!data || typeof data !== "object") return;
      const d = data as {
        mode?: ThemeMode;
        surface?: SurfaceThemeId;
        accent?: AccentThemeId;
        corner?: CornerStyle;
        triRolePreset?: TriRoleThemePresetId | null;
        sidebarRailStyle?: SidebarRailStyle;
      };
      if (d.mode) mode.set(d.mode);
      if (d.surface) surface.set(d.surface);
      if (d.accent) accent.set(d.accent);
      if (d.corner) corner.set(d.corner);
      if (d.triRolePreset !== undefined) triRolePreset.set(d.triRolePreset);
      if (d.sidebarRailStyle) sidebarRailStyle.set(d.sidebarRailStyle);
    });
  } catch {
    // ignore outside host
  }

  return (
    <View
      testID="boot-fixture-host"
      style={{
        flex: 1,
        backgroundColor: palette().bgBase,
        position: "relative",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <If when={progress().ready}>
        <View testID="boot-fixture-workspace">
          <Text testID="boot-fixture-ready-text">WORKSPACE_READY</Text>
        </View>
      </If>

      <Text testID="boot-fixture-counters">{`retry:${retryCount()}|enter:${enterNowCount()}|mounted:${splashMounted() ? 1 : 0}`}</Text>

      <If when={splashMounted()}>
        <BootSplash
          progress={progress}
          palette={palette}
          locale={locale}
          devMode={devMode}
          offlineThresholdMs={180}
          fadeDurationMs={80}
          onRetry={() => {
            retryCount.update((n) => n + 1);
            progress.set({
              ready: false,
              percent: 12,
              stageKey: "boot.stage.connecting",
              detail: "ws://127.0.0.1:48219/ws",
              error: null,
            });
          }}
          onEnterNow={() => {
            enterNowCount.update((n) => n + 1);
            progress.set({
              ready: true,
              percent: 100,
              stageKey: "boot.stage.ready",
              error: null,
              bypassed: true,
            });
          }}
          onExited={() => splashMounted.set(false)}
        />
      </If>
    </View>
  );
}

mount(BootSplashFixture);
