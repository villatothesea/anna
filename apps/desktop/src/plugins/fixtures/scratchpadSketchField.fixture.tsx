/**
 * Headless test fixture for `anna_push_scratchpad` / `scratchpad.pushed` -> `anna.sketchfield`:
 * mounts the real `WorkbenchShell` with an in-memory mock `PluginWindowBackend` (never spawns
 * real OS windows) and lets tests switch between `installed` (`anna.sketchfield` registered)
 * and `missing` (no plugins installed), plus dispatch push/clear events and inspect telemetry.
 */
import { mount, signal, Text, View } from "nsh";
import { WorkbenchShell } from "../../WorkbenchApp";
import { createAnnaStore } from "../../client/annaClient";
import {
  coerceIncomingScratchpadPushPayload,
  SKETCHFIELD_PLUGIN_ID,
} from "../host/scratchpadBridge";
import type { PluginWindowBackend } from "../host/runtime";
import { definePlugin } from "../sdk/types";

export default function ScratchpadSketchFieldFixture() {
  const mode = signal<"installed" | "missing">("installed");
  const winLog = signal<string[]>([]);
  const openWinKeys = signal<string[]>([]);
  const busLog = signal<string[]>([]);

  const mockSketchFieldPlugin = definePlugin({
    manifest: {
      hostApp: "anna",
      id: SKETCHFIELD_PLUGIN_ID,
      name: "ANNA SketchField",
      nameI18n: { zh: "ANNA SketchField", en: "ANNA SketchField" },
      version: "0.1.0",
      protocol: 1,
      icon: { kind: "builtin", name: "widget" },
      description: "Freeform vector scratchpad plugin",
      capabilities: ["canvas", "storage", "bus", "sidechat", "window"],
      entry: { kind: "builtin" },
    },
    mount(host) {
      const offPush = host.bus.subscribe("scratchpad.pushed", (msg) => {
        const p = msg.payload as { scene?: { title?: string; nodes?: unknown[] } } | undefined;
        const title = p?.scene?.title ?? "untitled";
        const count = Array.isArray(p?.scene?.nodes) ? p!.scene!.nodes!.length : 0;
        busLog.update((list) => [...list, `pushed:${title}:${count}`]);
      });
      const offClear = host.bus.subscribe("scratchpad.cleared", () => {
        busLog.update((list) => [...list, "cleared"]);
      });
      return {
        Panel: () => (
          <View testID="mock-sketchfield-panel" style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <Text>SketchField Mock</Text>
          </View>
        ),
        unmount() {
          offPush();
          offClear();
        },
      };
    },
  });

  const mockBackend: PluginWindowBackend = {
    available: () => true,
    open(li) {
      winLog.update((list) => [...list, `open:${li.pluginId}`]);
      openWinKeys.update((keys) => (keys.includes(li.key) ? keys : [...keys, li.key]));
    },
    focus(key) {
      const pid = key.split("@")[0] ?? key;
      winLog.update((list) => [...list, `focus:${pid}`]);
    },
    close(key) {
      const pid = key.split("@")[0] ?? key;
      winLog.update((list) => [...list, `close:${pid}`]);
      openWinKeys.update((keys) => keys.filter((k) => k !== key));
    },
  };

  const installedStore = createAnnaStore({ demoMode: true });
  const missingStore = createAnnaStore({ demoMode: true });
  const activeStore = () => (mode() === "installed" ? installedStore : missingStore);

  const pushDiagram = (title: string, nodeLabels: string[]) => {
    const payload = coerceIncomingScratchpadPushPayload({
      title,
      source: "anna",
      nodes: nodeLabels.map((label, idx) => ({
        id: `n_${idx + 1}`,
        shape: "rect",
        x: 40 + idx * 180,
        y: 80,
        label,
      })),
      edges:
        nodeLabels.length >= 2
          ? [{ from: "n_1", to: "n_2", label: "calls" }]
          : [],
    });
    if (payload) {
      activeStore().dispatchScratchpadEvent({ kind: "pushed", payload });
    }
  };

  return (
    <View style={{ flex: 1, flexDirection: "column" }}>
      <View style={{ flex: 1, minHeight: 0 }}>
        <If when={mode() === "installed"}>
          <WorkbenchShell
            demoMode
            skipAutoConnect
            store={installedStore}
            pluginBuiltins={[mockSketchFieldPlugin]}
            pluginWindowBackend={mockBackend}
          />
        </If>
        <If when={mode() === "missing"}>
          <WorkbenchShell
            demoMode
            skipAutoConnect
            store={missingStore}
            pluginBuiltins={[]}
            pluginWindowBackend={mockBackend}
          />
        </If>
      </View>

      {/* Compact headless control & telemetry strip (bottom-left; never collides with bottom-right notice) */}
      <View
        style={{
          height: 28,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 8,
          backgroundColor: "#1B1F27",
        }}
      >
        <View
          role="button"
          testID="fixture-mode-installed"
          onPress={() => {
            winLog.set([]);
            openWinKeys.set([]);
            busLog.set([]);
            mode.set("installed");
          }}
        >
          <Text style={{ fontSize: 11, color: "#ECEFF4" }}>Installed</Text>
        </View>
        <View
          role="button"
          testID="fixture-mode-missing"
          onPress={() => {
            winLog.set([]);
            openWinKeys.set([]);
            busLog.set([]);
            mode.set("missing");
          }}
        >
          <Text style={{ fontSize: 11, color: "#ECEFF4" }}>Missing</Text>
        </View>
        <View
          role="button"
          testID="fixture-push-1"
          onPress={() => pushDiagram("System Arch", ["Gateway", "Runtime"])}
        >
          <Text style={{ fontSize: 11, color: "#ECEFF4" }}>Push 1</Text>
        </View>
        <View
          role="button"
          testID="fixture-push-2"
          onPress={() => pushDiagram("Auth Flow", ["Client", "Token", "Store"])}
        >
          <Text style={{ fontSize: 11, color: "#ECEFF4" }}>Push 2</Text>
        </View>
        <View
          role="button"
          testID="fixture-clear"
          onPress={() => activeStore().dispatchScratchpadEvent({ kind: "cleared", clearedAt: Date.now() })}
        >
          <Text style={{ fontSize: 11, color: "#ECEFF4" }}>Clear</Text>
        </View>
        <Text testID="fixture-win-log" accessibilityLabel={winLog().join(",")} style={{ fontSize: 10, color: "#88C0D0" }}>
          {winLog().join(",") || "empty"}
        </Text>
        <Text testID="fixture-open-win-count" accessibilityLabel={String(openWinKeys().length)} style={{ fontSize: 10, color: "#88C0D0" }}>
          {String(openWinKeys().length)}
        </Text>
        <Text testID="fixture-bus-log" accessibilityLabel={busLog().join("|")} style={{ fontSize: 10, color: "#88C0D0" }}>
          {busLog().join("|") || "empty"}
        </Text>
      </View>
    </View>
  );
}

mount(ScratchpadSketchFieldFixture);
