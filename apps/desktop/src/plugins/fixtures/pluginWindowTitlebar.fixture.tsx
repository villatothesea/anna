import { mount, signal, Text, View } from "nsh";
import { getNordPalette } from "../../theme/nord";
import {
  createMemoryHostServices,
  PLUGIN_WINDOW_TITLEBAR_HEIGHT,
  PLUGIN_WINDOW_TITLEBAR_OPTIONS,
  PluginRegistry,
  PluginRuntime,
  PluginWindowSurface,
  type LiveInstance,
  type PluginWindowControlHandle,
} from "../host";
import type { AnnaPlugin, AnnaPluginManifest } from "../sdk/types";

const slottedManifest: AnnaPluginManifest = {
  protocol: 1,
  id: "acme.slotted",
  hostApp: "anna",
  name: "Slotted Studio",
  nameI18n: { zh: "插槽工作室", en: "Slotted Studio" },
  version: "1.0.0",
  description: "Standalone window plugin with custom titlebar slot",
  icon: { kind: "builtin", name: "widget" },
  entry: { kind: "builtin" },
  capabilities: ["window"],
};

const legacyManifest: AnnaPluginManifest = {
  protocol: 1,
  id: "acme.legacy",
  hostApp: "anna",
  name: "Legacy Board",
  nameI18n: { zh: "旧版画板", en: "Legacy Board" },
  version: "1.0.0",
  description: "Legacy plugin without custom titlebar slot",
  icon: { kind: "builtin", name: "chart" },
  entry: { kind: "builtin" },
  capabilities: ["window"],
};

const slottedPlugin: AnnaPlugin = {
  manifest: slottedManifest,
  mount(host) {
    const activeTab = signal<"canvas" | "notes">("canvas");
    return {
      TitleBarSlot: () => (
        <View testID="fixture-declarative-slot" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View
            role="button"
            testID="fixture-slot-tab-canvas"
            onPress={() => activeTab.set("canvas")}
            style={{ paddingHorizontal: 8, paddingVertical: 3 }}
          >
            <Text style={{ fontSize: 11 }}>Canvas</Text>
          </View>
          <View
            role="button"
            testID="fixture-slot-tab-notes"
            onPress={() => activeTab.set("notes")}
            style={{ paddingHorizontal: 8, paddingVertical: 3 }}
          >
            <Text style={{ fontSize: 11 }}>Notes</Text>
          </View>
        </View>
      ),
      Panel: () => (
        <View testID="fixture-slotted-panel" style={{ flex: 1, padding: 12 }}>
          <Text testID="fixture-active-tab">{`tab:${activeTab()} h:${host.window.titleBarHeight}`}</Text>
        </View>
      ),
    };
  },
};

const legacyPlugin: AnnaPlugin = {
  manifest: legacyManifest,
  mount() {
    return {
      Panel: () => (
        <View testID="fixture-legacy-panel" style={{ flex: 1, padding: 12 }}>
          <Text>Legacy Content</Text>
        </View>
      ),
    };
  },
};

function PluginWindowTitlebarFixture() {
  const palette = signal(getNordPalette("dark", "nord", "frost"));
  const locale = signal<"zh" | "en">("zh");
  const minimizedCount = signal(0);
  const closedCount = signal(0);
  const maximized = signal(false);
  const activeInstance = signal<LiveInstance | null>(null);
  const which = signal<"slotted" | "legacy">("slotted");

  const registry = new PluginRegistry();
  registry.registerBuiltin(slottedPlugin);
  registry.registerBuiltin(legacyPlugin);
  const runtime = new PluginRuntime({
    registry,
    services: createMemoryHostServices(),
    palette,
    fontSizeDelta: () => 0,
    locale,
  });

  const winControl: PluginWindowControlHandle = {
    minimize: () => minimizedCount.update((n) => n + 1),
    setMode: (mode) => maximized.set(mode === "maximized"),
    close: () => closedCount.update((n) => n + 1),
    isMaximized: () => maximized(),
    titleBarRightInset: () => 0,
  };

  let unsubImperative: (() => void) | null = null;
  const openKind = (kind: "slotted" | "legacy") => {
    which.set(kind);
    void runtime.open(kind === "slotted" ? "acme.slotted" : "acme.legacy", "ws-1").then((li) => {
      activeInstance.set(li);
    });
  };
  openKind("slotted");

  return (
    <View style={{ flex: 1, flexDirection: "column" }}>
      <View style={{ flexDirection: "row", gap: 8, padding: 6 }}>
        <View role="button" testID="fixture-switch-legacy" onPress={() => openKind("legacy")}>
          <Text>Legacy</Text>
        </View>
        <View role="button" testID="fixture-switch-slotted" onPress={() => openKind("slotted")}>
          <Text>Slotted</Text>
        </View>
        <View
          role="button"
          testID="fixture-set-imperative-slot"
          onPress={() => {
            const li = activeInstance();
            if (!li) return;
            unsubImperative = li.host.window.setTitleBarSlot(() => (
              <View testID="fixture-imperative-slot">
                <Text>Imperative Tool</Text>
              </View>
            ));
          }}
        >
          <Text>SetSlot</Text>
        </View>
        <View
          role="button"
          testID="fixture-clear-imperative-slot"
          onPress={() => {
            unsubImperative?.();
            unsubImperative = null;
          }}
        >
          <Text>ClearSlot</Text>
        </View>
        <Text
          testID="fixture-win-telemetry"
          accessibilityLabel={`min=${minimizedCount()},max=${maximized() ? 1 : 0},close=${closedCount()},opt=${PLUGIN_WINDOW_TITLEBAR_OPTIONS.style}:${PLUGIN_WINDOW_TITLEBAR_HEIGHT}`}
        >
          ok
        </Text>
      </View>

      <Each of={activeInstance() ? [activeInstance()!] : []} key={(li) => li.key}>
        {(li) => (
          <View style={{ flex: 1, minHeight: 0 }}>
            <PluginWindowSurface
              li={li()}
              runtime={runtime}
              palette={palette}
              locale={locale}
              winControl={winControl}
            />
          </View>
        )}
      </Each>
    </View>
  );
}

mount(PluginWindowTitlebarFixture);
