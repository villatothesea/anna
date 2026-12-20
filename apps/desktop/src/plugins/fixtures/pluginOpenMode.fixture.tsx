/**
 * Headless test fixture for plugin "Default open mode" (侧栏打开 / 独立窗口):
 * wires TopBar + RightPane (Settings → 插件 + PluginPanelHost) with two test plugins
 * (one with a `theme` setting like `anna.mathlab`, one with zero declared settings) and an
 * in-memory mock `PluginWindowBackend` (never opens real OS windows).
 */
import { computed, mount, signal, Text, View } from "nsh";
import { createAnnaStore } from "../../client/annaClient";
import { RightPane } from "../../components/RightPane";
import { TopBar } from "../../components/TopBar";
import { getThemePalette, fontSizeDelta } from "../../theme/nord";
import { bindPluginShortcuts, createPluginHost } from "../host";
import type { PluginWindowBackend } from "../host/runtime";
import { definePlugin } from "../sdk/types";

const mockMathLabPlugin = definePlugin({
  manifest: {
    id: "anna.mathlab",
    name: "ANNA MathField",
    nameI18n: { zh: "ANNA MathField", en: "ANNA MathField" },
    version: "1.0.0",
    protocol: 1,
    icon: { kind: "builtin", name: "widget" },
    description: "Interactive math workspace",
    descriptionI18n: { zh: "交互式数学画板工作区", en: "Interactive math workspace" },
    capabilities: ["storage", "window"],
    defaultShortcut: "Ctrl+Shift+M",
    entry: { kind: "builtin" },
    settings: [
      {
        key: "theme",
        type: "select",
        label: "Theme",
        labelI18n: { zh: "主题", en: "Theme" },
        description: "Follow ANNA or pin light/dark",
        descriptionI18n: { zh: "跟随 ANNA 主题或固定浅色/深色", en: "Follow ANNA or pin light/dark" },
        default: "follow",
        options: [
          { value: "follow", label: "Follow ANNA", labelI18n: { zh: "跟随 ANNA", en: "Follow ANNA" } },
          { value: "light", label: "Light", labelI18n: { zh: "浅色", en: "Light" } },
          { value: "dark", label: "Dark", labelI18n: { zh: "深色", en: "Dark" } },
        ],
      },
      {
        key: "snap",
        type: "boolean",
        label: "Snap to grid",
        labelI18n: { zh: "吸附网格", en: "Snap to grid" },
        default: true,
      },
    ],
  },
  mount: () => ({
    Panel: () => (
      <View testID="mock-mathlab-panel" style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Text>MathLab Ready</Text>
      </View>
    ),
  }),
});

const mockMinimalPlugin = definePlugin({
  manifest: {
    id: "test.minimal",
    name: "Minimal Panel",
    nameI18n: { zh: "极简面板", en: "Minimal Panel" },
    version: "1.0.0",
    protocol: 1,
    icon: { kind: "builtin", name: "star" },
    description: "Panel without declared settings",
    descriptionI18n: { zh: "无自定义配置项的插件", en: "Panel without declared settings" },
    capabilities: ["storage"],
    entry: { kind: "builtin" },
  },
  mount: () => ({
    Panel: () => (
      <View testID="mock-minimal-panel" style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Text>Minimal Ready</Text>
      </View>
    ),
  }),
});

export default function PluginOpenModeFixture() {
  const store = createAnnaStore({ demoMode: true });
  const themeMode = signal<"dark" | "light">("dark");
  const palette = computed(() => getThemePalette(themeMode(), store.surfaceTheme(), store.accentTheme(), store.cornerStyle()));

  const winLog = signal<string[]>([]);
  const openWinKeys = signal<string[]>([]);

  const pluginHost = createPluginHost({
    demoMode: true,
    palette,
    fontSizeDelta,
    locale: store.locale,
    builtins: [mockMathLabPlugin, mockMinimalPlugin],
    windows: false,
  });

  const mockBackend: PluginWindowBackend = {
    available: () => true,
    open: (li) => {
      winLog.update((list) => [...list, `open:${li.pluginId}`]);
      openWinKeys.update((keys) => (keys.includes(li.key) ? keys : [...keys, li.key]));
    },
    focus: (key) => {
      const pid = key.split("@")[0] ?? key;
      winLog.update((list) => [...list, `focus:${pid}`]);
    },
    close: (key) => {
      const pid = key.split("@")[0] ?? key;
      winLog.update((list) => [...list, `close:${pid}`]);
      openWinKeys.update((keys) => keys.filter((k) => k !== key));
    },
  };
  pluginHost.runtime.setWindowBackend(mockBackend);

  // Bind app-wide plugin quick-launch shortcuts (same path as WorkbenchApp.tsx)
  bindPluginShortcuts({
    manager: pluginHost.manager,
    workspaceId: () => store.activeProjectId() || "anna",
    openInSidebar: (pluginId) => store.openPluginView(pluginId),
  });

  // Start directly on Settings → 插件
  store.openSettingsTab("plugins");

  return (
    <View testID="plugin-open-mode-fixture" style={{ flex: 1, flexDirection: "column", backgroundColor: palette().bgBase }}>
      <TopBar
        store={store}
        palette={palette}
        themeMode={themeMode}
        onToggleTheme={() => themeMode.set(themeMode() === "dark" ? "light" : "dark")}
        onToggleSettings={() => store.toggleSettingsPane()}
        pluginManager={pluginHost.manager}
      />
      <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
        <View style={{ width: 220, padding: 10, gap: 6, borderRightWidth: 1, borderRightColor: palette().lineDefault }}>
          <Text testID="fixture-win-log" accessibilityLabel={winLog().join(",")}>
            {winLog().join(",") || "empty"}
          </Text>
          <Text testID="fixture-open-win-count" accessibilityLabel={String(openWinKeys().length)}>
            {String(openWinKeys().length)}
          </Text>
          <Text testID="fixture-right-view" accessibilityLabel={`${store.rightView().kind}:${store.activePluginId() ?? "none"}`}>
            {`${store.rightView().kind}:${store.activePluginId() ?? "none"}`}
          </Text>
          <View
            role="button"
            testID="fixture-open-launcher"
            onPress={() => store.openPluginView(null)}
            style={{ padding: 6, borderWidth: 1, borderColor: palette().lineDefault }}
          >
            <Text>Open Launcher</Text>
          </View>
          <View
            role="button"
            testID="fixture-close-windows"
            onPress={() => {
              for (const k of [...openWinKeys()]) {
                openWinKeys.update((keys) => keys.filter((x) => x !== k));
                pluginHost.runtime.notifyWindowClosed(k);
              }
            }}
            style={{ padding: 6, borderWidth: 1, borderColor: palette().lineDefault }}
          >
            <Text>Simulate Close Windows</Text>
          </View>
        </View>
        <View style={{ flex: 1, minHeight: 0 }}>
          <RightPane
            store={store}
            palette={palette}
            themeMode={themeMode}
            onSetTheme={(m) => themeMode.set(m)}
            onRequestMerge={() => {}}
            pluginHost={pluginHost}
          />
        </View>
      </View>
    </View>
  );
}

mount(PluginOpenModeFixture);
