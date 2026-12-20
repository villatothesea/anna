/**
 * Headless UI test fixture for Settings → 插件 one-click auto-update, local SHA-256 detection,
 * picker overwrite update, and module hot-reload without restarting ANNA.
 */
import { computed, mount, signal, Text, View } from "nsh";
import { ANNA_PLUGIN_HOST_APP } from "../../../../../packages/shared/src/plugin-protocol";
import { createAnnaStore } from "../../client/annaClient";
import { createMockPluginPackageBridge } from "../../client/pluginPackageBridge";
import { SettingsPluginsTab } from "../../components/SettingsPluginsTab";
import { TopBar } from "../../components/TopBar";
import { fontSizeDelta, getThemePalette } from "../../theme/nord";
import { createPluginHost, createMemoryHostServices } from "../host";
import { definePlugin } from "../sdk/types";

const SOURCE_PATH = "C:\\projects\\math\\dist\\plugins\\acme-hotmath.annaplugin";
const STEADY_PATH = "C:\\projects\\steady\\dist\\plugins\\acme-steady.annaplugin";

const MANIFEST_V1 = {
  hostApp: ANNA_PLUGIN_HOST_APP,
  id: "acme.hotmath",
  name: "Hot Math",
  nameI18n: { zh: "热更新数学板", en: "Hot Math" },
  version: "1.0.0",
  protocol: 1,
  icon: { kind: "builtin" as const, name: "widget" },
  description: "Hot-reloadable math board",
  descriptionI18n: { zh: "支持热更新的数学画板", en: "Hot-reloadable math board" },
  capabilities: ["storage" as const],
  entry: { kind: "directory" as const, module: "dist/index.js" },
  settings: [
    {
      key: "snap",
      type: "boolean" as const,
      label: "Snap to grid",
      labelI18n: { zh: "吸附网格", en: "Snap to grid" },
      default: true,
    },
  ],
};

const MANIFEST_V2 = { ...MANIFEST_V1, version: "1.1.0" };
const MANIFEST_V3 = { ...MANIFEST_V1, version: "1.2.0" };
const MANIFEST_STEADY = {
  hostApp: ANNA_PLUGIN_HOST_APP,
  id: "acme.steady",
  name: "Steady Notes",
  nameI18n: { zh: "稳定笔记", en: "Steady Notes" },
  version: "1.0.0",
  protocol: 1,
  icon: { kind: "builtin" as const, name: "widget" },
  description: "Up-to-date companion plugin",
  capabilities: ["storage" as const],
  entry: { kind: "directory" as const, module: "dist/index.js" },
};

export default function PluginUpdateFixture() {
  const store = createAnnaStore({ demoMode: true });
  const themeMode = signal<"dark" | "light">("dark");
  const palette = computed(() =>
    getThemePalette(themeMode(), store.surfaceTheme(), store.accentTheme(), store.cornerStyle()),
  );

  const loadCount = signal(0);
  const pickCount = signal(0);
  const ready = signal(false);

  const bridge = createMockPluginPackageBridge({
    mockPackages: {
      [SOURCE_PATH]: MANIFEST_V1,
      [STEADY_PATH]: MANIFEST_STEADY,
    },
  });

  const baseServices = createMemoryHostServices();
  const services = {
    ...baseServices,
    picker: {
      ...baseServices.picker,
      pickPackageFile: async () => {
        pickCount.update((n) => n + 1);
        return {
          name: "acme-hotmath-v3.annaplugin",
          bytes: new TextEncoder().encode(JSON.stringify(MANIFEST_V3)),
        };
      },
    },
  };

  const pluginHost = createPluginHost({
    demoMode: true,
    palette,
    fontSizeDelta,
    locale: store.locale,
    services,
    packages: bridge,
    builtins: [],
    windows: false,
  });

  pluginHost.registry.setExternalLoader(async (manifest) => {
    loadCount.update((n) => n + 1);
    return definePlugin({
      manifest,
      mount: () => ({
        Panel: () => <View testID="hotmath-panel" />,
      }),
    });
  });

  // Seed v1.0.0 installed from SOURCE_PATH with custom user setting (snap=false) plus an up-to-date
  // second plugin (`acme.steady`), then simulate local package rebuilt to v1.1.0 at SOURCE_PATH.
  void (async () => {
    await pluginHost.manager.installPackage({ filePath: SOURCE_PATH });
    await pluginHost.manager.installPackage({ filePath: STEADY_PATH });
    await pluginHost.manager.setSetting("acme.hotmath", "snap", false);
    bridge.registerMockPackage(SOURCE_PATH, MANIFEST_V2);
    ready.set(true);
  })();

  return (
    <View testID="plugin-update-fixture" style={{ flex: 1, backgroundColor: palette().bgBase }}>
      <TopBar
        store={store}
        palette={palette}
        themeMode={themeMode}
        onToggleTheme={() => themeMode.set(themeMode() === "dark" ? "light" : "dark")}
        onToggleSettings={() => store.toggleSettingsPane()}
        pluginManager={pluginHost.manager}
      />
      <View style={{ flex: 1, padding: 14, gap: 10 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Text testID="fixture-load-count" accessibilityLabel={String(loadCount())}>
          {String(loadCount())}
        </Text>
        <Text testID="fixture-pick-count" accessibilityLabel={String(pickCount())}>
          {String(pickCount())}
        </Text>
        <View
          role="button"
          testID="fixture-rebuild-same-ver"
          onPress={() => {
            bridge.registerMockPackage(SOURCE_PATH, MANIFEST_V2, "same-ver-rebuilt-sha256-token");
          }}
          style={{ padding: 4, borderWidth: 1, borderColor: palette().lineDefault }}
        >
          <Text>Rebuild Same Version</Text>
        </View>
      </View>

      <If when={ready()}>
        <SettingsPluginsTab store={store} palette={palette} manager={pluginHost.manager} />
      </If>
      </View>
    </View>
  );
}

mount(PluginUpdateFixture);
