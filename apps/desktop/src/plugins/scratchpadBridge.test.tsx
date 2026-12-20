import { computed, signal } from "nsh";
import { expect, open, test } from "nsh/test";
import { RIGHT_PANE_VIEW_ORDER } from "../components/RightPane";
import { getThemePalette, fontSizeDelta } from "../theme/nord";
import {
  coerceIncomingScratchpadPushPayload,
  createPluginHost,
  deliverScratchpadClearToSketchField,
  deliverScratchpadPushToSketchField,
  SKETCHFIELD_PLUGIN_ID,
} from "./host";
import type { PluginWindowBackend } from "./host/runtime";
import { definePlugin } from "./sdk/types";

function createTestHost(opts?: { withSketchField?: boolean; windowAvailable?: boolean }) {
  const palette = computed(() => getThemePalette("dark", "nord", "frost", 6));
  const locale = signal<"zh" | "en">("zh");
  const receivedBus: Array<{ topic: string; payload: unknown }> = [];
  const winEvents: string[] = [];

  const sketchFieldMock = definePlugin({
    manifest: {
      hostApp: "anna",
      id: SKETCHFIELD_PLUGIN_ID,
      name: "ANNA SketchField",
      version: "0.1.0",
      protocol: 1,
      icon: { kind: "builtin", name: "widget" },
      description: "Mock SketchField",
      capabilities: ["canvas", "storage", "bus", "window"],
      entry: { kind: "builtin" },
    },
    mount(host) {
      host.bus.subscribe("scratchpad.pushed", (m) => receivedBus.push({ topic: m.topic, payload: m.payload }));
      host.bus.subscribe("scratchpad.cleared", (m) => receivedBus.push({ topic: m.topic, payload: m.payload }));
      return { Panel: () => null as unknown as never };
    },
  });

  const host = createPluginHost({
    demoMode: true,
    palette,
    fontSizeDelta,
    locale,
    builtins: opts?.withSketchField ? [sketchFieldMock] : [],
    windows: false,
  });

  const backend: PluginWindowBackend = {
    available: () => opts?.windowAvailable !== false,
    open: (li) => winEvents.push(`open:${li.key}`),
    focus: (key) => winEvents.push(`focus:${key}`),
    close: (key) => winEvents.push(`close:${key}`),
  };
  host.runtime.setWindowBackend(backend);

  return { host, receivedBus, winEvents };
}

test("built-in scratchpad view and TopBar button are completely removed from ANNA desktop", async () => {
  expect(RIGHT_PANE_VIEW_ORDER.map((item) => item.id)).not.toContain("scratchpad");

  const app = await open("../../App.demo.tsx", { width: 1440, height: 900, platform: "windows" });
  expect(app.count("id:topbar-scratchpad-btn")).toBe(0);
  expect(app.layout("id:topbar-scratchpad-btn")).toBeNull();
  expect(app.layout("id:topbar-audit-btn")).not.toBeNull();
  expect(app.layout("id:topbar-settings-btn")).not.toBeNull();
});

test("coerceIncomingScratchpadPushPayload accepts both Daemon push payloads and raw anna_push_scratchpad payloads", () => {
  const fromDaemon = coerceIncomingScratchpadPushPayload({
    id: "sp_1",
    scene: {
      title: "Daemon Diagram",
      nodes: [{ id: "a", x: 10, y: 20, label: "API" }],
      edges: [],
    },
    source: "worker",
    sourceLabel: "FE-WORKER",
    pushedAt: 123456,
  });
  expect(fromDaemon).not.toBeNull();
  expect(fromDaemon!.id).toBe("sp_1");
  expect(fromDaemon!.scene.title).toBe("Daemon Diagram");
  expect(fromDaemon!.scene.nodes).toHaveLength(1);
  expect(fromDaemon!.source).toBe("worker");
  expect(fromDaemon!.sourceLabel).toBe("FE-WORKER");

  const fromRawMcp = coerceIncomingScratchpadPushPayload({
    title: "Raw MCP",
    nodes: [
      { id: "n1", x: 0, y: 0, label: "Start" },
      { id: "n2", x: 200, y: 0, label: "End" },
    ],
    edges: [{ from: "n1", to: "n2", label: "next" }],
  });
  expect(fromRawMcp).not.toBeNull();
  expect(fromRawMcp!.scene.title).toBe("Raw MCP");
  expect(fromRawMcp!.scene.nodes).toHaveLength(2);
  expect(fromRawMcp!.scene.edges).toHaveLength(1);
  expect(fromRawMcp!.source).toBe("anna");

  expect(coerceIncomingScratchpadPushPayload(null)).toBeNull();
  expect(coerceIncomingScratchpadPushPayload({ title: "Missing nodes" })).toBeNull();
});

test("deliverScratchpadPushToSketchField routes to standalone window, focuses existing window on subsequent pushes, falls back to sidebar when windowing unavailable, and reports not_installed / disabled cleanly", async () => {
  const payload1 = coerceIncomingScratchpadPushPayload({
    title: "Diagram One",
    nodes: [{ id: "n1", x: 16, y: 16, label: "Core" }],
  })!;
  const payload2 = coerceIncomingScratchpadPushPayload({
    title: "Diagram Two",
    nodes: [
      { id: "n1", x: 16, y: 16, label: "A" },
      { id: "n2", x: 240, y: 16, label: "B" },
    ],
  })!;

  // 1. Not installed
  const missing = createTestHost({ withSketchField: false });
  const missingRes = await deliverScratchpadPushToSketchField(
    {
      registry: missing.host.registry,
      runtime: missing.host.runtime,
      manager: missing.host.manager,
      getWorkspaceId: () => "anna",
      openInSidebar: () => {},
    },
    { kind: "pushed", payload: payload1 },
  );
  expect(missingRes).toEqual({ status: "not_installed" });

  // 2. Installed & enabled -> opens standalone window + publishes on bus; 2nd push focuses existing window without duplicating
  const installed = createTestHost({ withSketchField: true, windowAvailable: true });
  const firstRes = await deliverScratchpadPushToSketchField(
    {
      registry: installed.host.registry,
      runtime: installed.host.runtime,
      manager: installed.host.manager,
      getWorkspaceId: () => "proj_a",
      openInSidebar: () => {},
    },
    { kind: "pushed", payload: payload1 },
  );
  expect(firstRes).toEqual({
    status: "delivered",
    mode: "window",
    instanceKey: `${SKETCHFIELD_PLUGIN_ID}@proj_a`,
  });
  expect(installed.winEvents).toEqual([`open:${SKETCHFIELD_PLUGIN_ID}@proj_a`]);
  expect(installed.receivedBus).toHaveLength(1);
  expect(installed.receivedBus[0]!.topic).toBe("scratchpad.pushed");

  const secondRes = await deliverScratchpadPushToSketchField(
    {
      registry: installed.host.registry,
      runtime: installed.host.runtime,
      manager: installed.host.manager,
      getWorkspaceId: () => "proj_b",
      openInSidebar: () => {},
    },
    { kind: "pushed", payload: payload2 },
  );
  expect(secondRes).toEqual({
    status: "delivered",
    mode: "window",
    instanceKey: `${SKETCHFIELD_PLUGIN_ID}@proj_a`,
  });
  expect(installed.winEvents).toEqual([
    `open:${SKETCHFIELD_PLUGIN_ID}@proj_a`,
    `focus:${SKETCHFIELD_PLUGIN_ID}@proj_a`,
  ]);
  expect(installed.receivedBus).toHaveLength(2);

  // Clear forwards to live instance
  expect(deliverScratchpadClearToSketchField(installed.host.runtime, 999)).toBe(1);
  expect(installed.receivedBus[2]?.topic).toBe("scratchpad.cleared");

  // 3. Disabled -> returns disabled cleanly
  await installed.host.manager.setEnabled(SKETCHFIELD_PLUGIN_ID, false);
  const disabledRes = await deliverScratchpadPushToSketchField(
    {
      registry: installed.host.registry,
      runtime: installed.host.runtime,
      manager: installed.host.manager,
      getWorkspaceId: () => "proj_a",
      openInSidebar: () => {},
    },
    { kind: "pushed", payload: payload1 },
  );
  expect(disabledRes).toEqual({ status: "disabled" });

  // 4. Desktop windows unavailable -> falls back to right sidebar and still delivers payload
  const docked = createTestHost({ withSketchField: true, windowAvailable: false });
  const sidebarOpened: string[] = [];
  const dockedRes = await deliverScratchpadPushToSketchField(
    {
      registry: docked.host.registry,
      runtime: docked.host.runtime,
      manager: docked.host.manager,
      getWorkspaceId: () => "anna",
      openInSidebar: (id) => sidebarOpened.push(id),
    },
    { kind: "pushed", payload: payload1 },
  );
  expect(dockedRes).toEqual({
    status: "delivered",
    mode: "docked",
    instanceKey: `${SKETCHFIELD_PLUGIN_ID}@anna`,
  });
  expect(sidebarOpened).toEqual([SKETCHFIELD_PLUGIN_ID]);
  expect(docked.receivedBus).toHaveLength(1);
});

test("WorkbenchShell end-to-end: anna_push_scratchpad auto-opens/focuses SketchField window when installed, and shows lightweight Settings → Plugins notice when missing", async () => {
  const app = await open("./fixtures/scratchpadSketchField.fixture.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
  });

  await app.waitFor("id:workbench-root");
  expect(app.layout("id:topbar-scratchpad-btn")).toBeNull();

  // 1. Installed mode: 1st push opens standalone SketchField window and delivers payload on bus
  await app.press("id:fixture-push-1");
  await app.waitUntil(() => app.accessibility("id:fixture-win-log")?.name === "open:anna.sketchfield");
  await app.waitUntil(() => app.accessibility("id:fixture-bus-log")?.name === "pushed:System Arch:2");
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("1");
  expect(app.layout("id:sketchfield-missing-notice")).toBeNull();

  // 2. Installed mode: 2nd push focuses existing standalone window (no duplicate) and delivers 2nd payload
  await app.press("id:fixture-push-2");
  await app.waitUntil(
    () => app.accessibility("id:fixture-win-log")?.name === "open:anna.sketchfield,focus:anna.sketchfield",
  );
  await app.waitUntil(
    () => app.accessibility("id:fixture-bus-log")?.name === "pushed:System Arch:2|pushed:Auth Flow:3",
  );
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("1");

  // 3. Clear forwards to live SketchField instance
  await app.press("id:fixture-clear");
  await app.waitUntil(
    () =>
      app.accessibility("id:fixture-bus-log")?.name ===
      "pushed:System Arch:2|pushed:Auth Flow:3|cleared",
  );

  // 4. Installed but disabled: disable SketchField in Settings → Plugins, push shows disabled notice, clicking "启用并打开" re-enables & delivers
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-plugins");
  await app.waitFor("id:settings-plugin-toggle-anna.sketchfield-off");
  await app.press("id:settings-plugin-toggle-anna.sketchfield-off");
  await app.waitUntil(() => app.accessibility("id:fixture-open-win-count")?.name === "0");

  await app.press("id:fixture-push-1");
  await app.waitFor("id:sketchfield-missing-notice");
  expect(app.layout("id:sketchfield-notice-enable")).not.toBeNull();
  await app.press("id:sketchfield-notice-enable");
  await app.waitUntil(() => app.layout("id:sketchfield-missing-notice") === null);
  await app.waitUntil(() => app.accessibility("id:fixture-open-win-count")?.name === "1");
  expect(app.accessibility("id:fixture-bus-log")?.name).toContain("pushed:System Arch:2");

  // 5. Missing mode (SketchField not installed): push shows lightweight notice guiding to Settings → Plugins (`anna-sketchfield.annaplugin`)
  await app.press("id:fixture-mode-missing");
  await app.wait(50);
  await app.press("id:fixture-push-1");
  await app.waitFor("id:sketchfield-missing-notice");
  const noticeText = app.texts().join("\n");
  expect(noticeText).toContain("anna-sketchfield.annaplugin");
  expect(app.layout("id:sketchfield-notice-enable")).toBeNull();

  // Clicking the CTA jumps directly to Settings → Plugins and dismisses the notice
  await app.press("id:sketchfield-notice-open-settings");
  await app.waitUntil(() => app.layout("id:sketchfield-missing-notice") === null);
  await app.waitFor("id:settings-plugins-tab");
});
