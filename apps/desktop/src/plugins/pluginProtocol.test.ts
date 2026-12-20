import { signal } from "nsh";
import { expect, test } from "nsh/test";
import {
  ANNA_PLUGIN_HOST_APP,
  DEFAULT_PLUGIN_OPEN_MODE,
  findPluginShortcutConflict,
  formatPluginShortcutDisplay,
  isAnnaPluginFileName,
  normalizePluginOpenMode,
  normalizePluginShortcut,
  parseInstallPluginArg,
  PLUGIN_BUS_TOPICS,
  pluginShortcutFromKeyEvent,
  clampSidechatContext,
  normalizePluginSettings,
  resolveEffectivePluginShortcuts,
  resolvePluginSvgIconSrc,
  validatePluginSettingsSchema,
  validatePluginShortcut,
  parsePluginProjectFile,
  validatePluginManifest,
  type AnnaPluginManifest,
  type PluginMathLayout,
  type PluginSidechatContext,
} from "../../../../packages/shared/src/plugin-protocol";
import "../client/registerDemoFixtures";
import { createAnnaStore } from "../client/annaClient";
import { buildPluginOptionEntries, resolvePluginInstallHintKey } from "../components/SettingsPluginsTab";
import { en, t, zh } from "../i18n";
import { createMockPluginPackageBridge } from "../client/pluginPackageBridge";
import { NORD_DARK, NORD_LIGHT, type NordPalette } from "../theme/nord";
import { sketchPadPlugin, SKETCHPAD_PLUGIN_ID } from "./fixtures/sketchpad/SketchPadPlugin";
import type {
  SkillCatalogEntryDTO,
  SkillCatalogSnapshotDTO,
  SkillDetailDTO,
  SkillGroupDTO,
  SkillImportPreviewResultDTO,
  SkillReloadResultDTO,
  SkillUpdateCheckItemDTO,
} from "../../../../packages/shared/src/skills";
import { createStorePluginSkillsBridge } from "../client/pluginSkillsBridge";
import type { PluginSkillsBackend } from "./host/skills";
import { buildPluginChunkId } from "./host/externalLoader";
import { drawPluginPathIcon } from "./host/PluginPanelHost";
import {
  addPoint,
  areaTex,
  deserializeSketch,
  emptySketch,
  labelForSeq,
  polygonArea,
  screenToWorld,
  serializeSketch,
  sketchToSvg,
  worldToScreen,
  zoomAt,
} from "./fixtures/sketchpad/sketchModel";
import { PluginEventBus, topicMatches } from "./host/eventBus";
import { PluginManager } from "./host/manager";
import { PluginPreferences, PLUGIN_OPEN_MODE_KEY, PLUGIN_SHORTCUTS_KEY } from "./host/preferences";
import { PluginRegistry } from "./host/registry";
import { PluginRuntime, pluginStorageKey, PLUGIN_STATE_KEY, type PluginWindowBackend } from "./host/runtime";
import { createMemoryHostServices } from "./host/services";
import { texToPlainText } from "./sdk/math";
import { definePlugin, type AnnaPlugin, type AnnaPluginHostApi } from "./sdk/types";

const baseManifest: AnnaPluginManifest = {
  id: "test.plugin",
  name: "Test",
  version: "1.0.0",
  protocol: 1,
  icon: { kind: "builtin", name: "widget" },
  description: "t",
  capabilities: ["storage"],
  entry: { kind: "builtin" },
};

type MemoryServices = ReturnType<typeof createMemoryHostServices>;

function makeRuntime(opts?: { services?: MemoryServices; plugins?: AnnaPlugin[]; palette?: () => NordPalette; idleEvictMs?: number }) {
  const services: MemoryServices = opts?.services ?? createMemoryHostServices();
  const registry = new PluginRegistry();
  for (const p of opts?.plugins ?? [sketchPadPlugin as AnnaPlugin]) registry.registerBuiltin(p);
  const runtime = new PluginRuntime({
    registry,
    services,
    palette: opts?.palette ?? (() => NORD_DARK),
    fontSizeDelta: () => 0,
    idleEvictMs: opts?.idleEvictMs,
    locale: () => "zh",
    persistDebounceMs: 0,
  });
  return { runtime, registry, services };
}

/* ------------------------------------------------------------------------------------------- */

test("manifest validation accepts the sketchpad manifest and rejects malformed ones", () => {
  expect(validatePluginManifest(sketchPadPlugin.manifest).ok).toBe(true);
  const bad = (patch: Record<string, unknown>) => validatePluginManifest({ ...baseManifest, ...patch });
  expect(bad({ id: "Bad Id" }).ok).toBe(false);
  expect(bad({ protocol: 99 }).ok).toBe(false);
  expect(bad({ capabilities: ["storage", "root"] }).ok).toBe(false);
  expect(bad({ entry: { kind: "directory", module: "../escape.js" } }).ok).toBe(false);
  expect(bad({ entry: { kind: "directory", module: "C:/abs.js" } }).ok).toBe(false);
  expect(bad({ entry: { kind: "directory", module: "dist/index.js" } }).ok).toBe(true);
  expect(bad({ projectFile: { extension: ".geo" } }).ok).toBe(false);
  expect(validatePluginManifest(null).ok).toBe(false);
  // TopBar icons: builtin name, SVG file (incl. dual-theme + small optical master), or inline vector path data
  expect(bad({ icon: { kind: "svg", src: "icon.svg" } }).ok).toBe(true);
  expect(
    bad({
      icon: {
        kind: "svg",
        src: "icon-light.svg",
        darkSrc: "icon-dark.svg",
        smSrc: "icon-sm-light.svg",
        smDarkSrc: "icon-sm-dark.svg",
        tintable: false,
      },
    }).ok,
  ).toBe(true);
  expect(bad({ icon: { kind: "svg", src: "icon.svg", smSrc: "icon-24.svg", tintable: true } }).ok).toBe(true);
  expect(bad({ icon: { kind: "svg", src: "icon.svg", darkSrc: "" } }).ok).toBe(false);
  expect(
    resolvePluginSvgIconSrc({ kind: "svg", src: "glyph-48.svg", smSrc: "glyph-24.svg", tintable: true }, "light", 20),
  ).toBe("glyph-24.svg");
  expect(
    resolvePluginSvgIconSrc({ kind: "svg", src: "glyph-48.svg", smSrc: "glyph-24.svg", tintable: true }, "dark", 32),
  ).toBe("glyph-24.svg");
  expect(
    resolvePluginSvgIconSrc({ kind: "svg", src: "glyph-48.svg", smSrc: "glyph-24.svg", tintable: true }, "dark", 48),
  ).toBe("glyph-48.svg");
  expect(bad({ icon: { kind: "path", paths: ["M4 20 L12 4 L20 20 Z"], viewBox: 24, mode: "stroke", strokeWidth: 1.5 } }).ok).toBe(true);
  expect(bad({ icon: { kind: "path", paths: [] } }).ok).toBe(false);
  expect(bad({ icon: { kind: "path", paths: ["M0 0"], mode: "dashed" } }).ok).toBe(false);
  expect(bad({ icon: { kind: "path", paths: ["M0 0"], viewBox: 0 } }).ok).toBe(false);
  expect(bad({ icon: { kind: "emoji", value: "x" } }).ok).toBe(false);
});

test("path icons scale from their viewBox and follow the theme color", () => {
  const calls: string[] = [];
  const cx = {
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    scale: (x: number, y: number) => calls.push(`scale ${x} ${y}`),
    stroke: () => calls.push("stroke"),
    fill: () => calls.push("fill"),
    set strokeStyle(v: string) { calls.push(`strokeStyle ${v}`); },
    set fillStyle(v: string) { calls.push(`fillStyle ${v}`); },
    set lineWidth(v: number) { calls.push(`lineWidth ${v}`); },
    set lineCap(_v: string) {},
    set lineJoin(_v: string) {},
  } as unknown as Parameters<typeof drawPluginPathIcon>[0];
  drawPluginPathIcon(cx, { kind: "path", paths: ["M4 20 L12 4 L20 20 Z", "M8 14 H16"] }, 18, "#abcdef");
  expect(calls).toEqual(["save", "scale 0.75 0.75", "strokeStyle #abcdef", "lineWidth 1.5", "stroke", "stroke", "restore"]);
  calls.length = 0;
  drawPluginPathIcon(cx, { kind: "path", paths: ["M0 0 H32 V32 Z"], viewBox: 32, mode: "fill" }, 16, "#123456");
  expect(calls).toEqual(["save", "scale 0.5 0.5", "fillStyle #123456", "fill", "restore"]);
});

test("project files round-trip and refuse other plugins' files", () => {
  const raw = JSON.stringify({ format: "anna-plugin-project", formatVersion: 1, pluginId: "a.b.c", pluginVersion: "1.0.0", schemaVersion: 2, savedAt: 1, data: { x: 1 } });
  expect(parsePluginProjectFile(raw, "a.b.c")?.schemaVersion).toBe(2);
  expect(parsePluginProjectFile(raw, "other.id")).toBeNull();
  expect(parsePluginProjectFile("{not json", "a.b.c")).toBeNull();
});

test("sidechat contexts are clamped to the protocol limits", () => {
  const ctx: PluginSidechatContext = {
    pluginId: "a.b.c",
    pluginVersion: "1.0.0",
    instanceKey: "a.b.c@w",
    workspaceId: "w",
    title: "t",
    summary: "x".repeat(5000),
    selection: Array.from({ length: 300 }, (_, i) => ({ id: `${i}`, kind: "k", label: "l" })),
    state: { blob: "y".repeat(70 * 1024) },
    revision: 0,
    capturedAt: 0,
  };
  const c = clampSidechatContext(ctx);
  expect(c.summary.length).toBe(4000);
  expect(c.selection.length).toBe(200);
  expect(c.state).toBeUndefined();
});

test("event bus: wildcard topics, addressing, request/reply and timeout", async () => {
  expect(topicMatches("plugin.*", "plugin.command")).toBe(true);
  expect(topicMatches("plugin.command", "plugin.commands")).toBe(false);
  const bus = new PluginEventBus();
  const seen: string[] = [];
  bus.subscribe({ topic: "x.*", pluginId: "p1", instanceKey: "p1@a", handler: (m) => seen.push(`a:${m.topic}`) });
  bus.subscribe({ topic: "x.*", pluginId: "p1", instanceKey: "p1@b", handler: (m) => seen.push(`b:${m.topic}`) });
  bus.publish({ topic: "x.one", source: "host", pluginId: "p1", instanceKey: "p1@a" });
  bus.publish({ topic: "x.two", source: "host", pluginId: "*" });
  bus.publish({ topic: "x.three", source: "host", pluginId: "p2" });
  expect(seen).toEqual(["a:x.one", "a:x.two", "b:x.two"]);

  bus.subscribe({ topic: "echo", pluginId: "p1", handler: (m) => bus.reply(m, "plugin", { payload: { got: m.payload ?? null } }) });
  const reply = await bus.request({ topic: "echo", source: "agent", pluginId: "p1", payload: 7 });
  expect(reply.payload).toEqual({ got: 7 });
  await expect(bus.request({ topic: "nobody", source: "agent", pluginId: "p1" }, 20)).rejects.toMatchObject({ code: "ERR_TIMEOUT" });
});

test("registry: builtins, duplicate ids, folder discovery and external loader", async () => {
  const registry = new PluginRegistry();
  registry.registerBuiltin(sketchPadPlugin as AnnaPlugin);
  expect(() => registry.registerBuiltin(sketchPadPlugin as AnnaPlugin)).toThrow("already registered");

  const services = createMemoryHostServices();
  const root = "/memory/plugins/_packages";
  const dirManifest = {
    ...baseManifest,
    hostApp: ANNA_PLUGIN_HOST_APP,
    id: "ext.demo-plugin",
    entry: { kind: "directory", module: "index.js" },
  };
  services.memory.files.set(`${root}/geo/anna-plugin.json`, JSON.stringify(dirManifest));
  services.memory.files.set(`${root}/broken/anna-plugin.json`, "{oops");
  services.memory.files.set(`${root}/wronghost/anna-plugin.json`, JSON.stringify({ ...dirManifest, id: "ext.wrong-host", hostApp: "other-app" }));
  services.memory.files.set(`${root}/clash/anna-plugin.json`, JSON.stringify({ ...dirManifest, id: SKETCHPAD_PLUGIN_ID }));
  const res = await registry.discoverDirectory(root, services.files);
  expect(res.added).toEqual(["ext.demo-plugin"]);
  expect(res.rejected.map((r) => r.folder).sort()).toEqual(["broken", "clash", "wronghost"]);
  expect(registry.get("ext.demo-plugin")?.status).toBe("unloaded");

  await expect(registry.resolve("ext.demo-plugin")).rejects.toMatchObject({ code: "ERR_UNAVAILABLE" });
  registry.setExternalLoader(async (manifest) => definePlugin({ manifest, mount: () => ({ Panel: () => null as never }) }));
  const loaded = await registry.resolve("ext.demo-plugin");
  expect(loaded.manifest.id).toBe("ext.demo-plugin");
  expect(registry.get("ext.demo-plugin")?.status).toBe("ready");
});

test("runtime lifecycle: mount, command, persist, unmount and restore per workspace", async () => {
  const { runtime, services } = makeRuntime();
  const li = await runtime.open(SKETCHPAD_PLUGIN_ID, "proj-a");
  expect(li.status()).toBe("ready");
  expect(li.host.instanceKey).toBe("anna.sketchpad@proj-a");
  expect(await runtime.open(SKETCHPAD_PLUGIN_ID, "proj-a")).toBe(li);

  const added = await runtime.sendCommand(SKETCHPAD_PLUGIN_ID, { name: "addPoint", args: { x: 1, y: 2 } }, { source: "agent" });
  expect(added).toEqual({ id: "p0", label: "A" });
  await runtime.sendCommand(SKETCHPAD_PLUGIN_ID, { name: "addPoint", args: { x: 3, y: 0 } }, { source: "agent" });
  await expect(runtime.sendCommand(SKETCHPAD_PLUGIN_ID, { name: "nope" })).rejects.toMatchObject({ code: "ERR_NO_HANDLER" });

  await runtime.close(li.key);
  expect(runtime.getInstance(li.key)).toBeUndefined();
  const stored = services.memory.kv.get(pluginStorageKey(SKETCHPAD_PLUGIN_ID, "proj-a", PLUGIN_STATE_KEY));
  expect(stored).toBeTruthy();
  expect(JSON.parse(stored!).schemaVersion).toBe(1);

  const again = await runtime.open(SKETCHPAD_PLUGIN_ID, "proj-a");
  const state = (await runtime.sendCommand(SKETCHPAD_PLUGIN_ID, { name: "getState" }, { instanceKey: again.key })) as { points: unknown[] };
  expect(state.points.length).toBe(2);

  const other = await runtime.open(SKETCHPAD_PLUGIN_ID, "proj-b");
  const otherState = (await runtime.sendCommand(SKETCHPAD_PLUGIN_ID, { name: "getState" }, { instanceKey: other.key })) as { points: unknown[] };
  expect(otherState.points.length).toBe(0);
});

test("host storage is scoped per plugin + workspace and guarded by capabilities", async () => {
  const noStorage = definePlugin({ manifest: { ...baseManifest, id: "test.nostorage", capabilities: [] }, mount: () => ({ Panel: () => null as never }) });
  const { runtime, services } = makeRuntime({ plugins: [sketchPadPlugin as AnnaPlugin, noStorage as AnnaPlugin] });
  const a = await runtime.open(SKETCHPAD_PLUGIN_ID, "w1");
  const b = await runtime.open(SKETCHPAD_PLUGIN_ID, "w2");
  await a.host.storage.set("prefs", { grid: true });
  expect(await a.host.storage.get("prefs")).toEqual({ grid: true });
  expect(await b.host.storage.get("prefs")).toBeNull();
  expect(await a.host.storage.keys()).toEqual(["prefs"]);
  await expect(a.host.storage.set("__state__", 1)).rejects.toMatchObject({ code: "ERR_INVALID" });
  await a.host.storage.clear();
  expect(await a.host.storage.keys()).toEqual([]);
  expect([...services.memory.kv.keys()].every((k) => k.startsWith("anna.plugin/v1/"))).toBe(true);

  const n = await runtime.open("test.nostorage", "w1");
  await expect(n.host.storage.get("x")).rejects.toMatchObject({ code: "ERR_CAPABILITY" });
  expect(() => n.host.bus.publish("x")).toThrow("capability");
});

test("sidechat anchor: context, actions, revision and default anchor", async () => {
  const bare = definePlugin({ manifest: { ...baseManifest, id: "test.bare" }, mount: () => ({ Panel: () => null as never, serialize: () => ({ n: 1 }) }) });
  const { runtime } = makeRuntime({ plugins: [sketchPadPlugin as AnnaPlugin, bare as AnnaPlugin] });
  const li = await runtime.open(SKETCHPAD_PLUGIN_ID, "w");
  const r0 = li.revision();
  const add = await runtime.applySidechatAction(li.key, { id: "a1", kind: "add-point", payload: { x: 0, y: 0, label: "O" } });
  expect(add.ok).toBe(true);
  await runtime.applySidechatAction(li.key, { id: "a2", kind: "add-point", payload: { x: 4, y: 0 } });
  await runtime.applySidechatAction(li.key, { id: "a3", kind: "add-point", payload: { x: 0, y: 3 } });
  expect(li.revision()).toBeGreaterThan(r0);
  const bad = await runtime.applySidechatAction(li.key, { id: "a4", kind: "teleport" });
  expect(bad.ok).toBe(false);

  const ctx = await runtime.getSidechatContext(li.key);
  expect(ctx.pluginId).toBe(SKETCHPAD_PLUGIN_ID);
  expect(ctx.instanceKey).toBe(li.key);
  expect(ctx.summary).toContain("area 6.00");
  expect(ctx.selection[0]?.kind).toBe("point");
  expect(ctx.snapshot?.svg).toContain("<svg");

  const viaBus = await runtime.bus.request({ topic: PLUGIN_BUS_TOPICS.sidechatContextRequest, source: "daemon", pluginId: SKETCHPAD_PLUGIN_ID });
  expect((viaBus.payload as { title: string }).title).toBe("Sketch");
  const snap = await runtime.requestSnapshot(SKETCHPAD_PLUGIN_ID, { source: "agent" });
  expect(snap.svg).toContain("<svg");

  const anchors = runtime.listSidechatAnchors();
  expect(anchors.some((a) => a.instanceKey === li.key && a.supportsActions)).toBe(true);

  const b = await runtime.open("test.bare", "w");
  const dctx = await runtime.getSidechatContext(b.key);
  expect(dctx.state).toEqual({ n: 1 });
  expect((await runtime.applySidechatAction(b.key, { id: "x", kind: "any" })).ok).toBe(false);
});

test("files: project save/list/open, svg/text exports, png without raster backend", async () => {
  const services = createMemoryHostServices();
  const { runtime } = makeRuntime({ services });
  const li = await runtime.open(SKETCHPAD_PLUGIN_ID, "proj:1");
  const path = await li.host.files.saveProject({ points: [] }, { name: "my/sketch" });
  expect(path).toBe("/memory/plugins/anna.sketchpad/proj_1/projects/my_sketch.annasketch");
  const saved = JSON.parse(services.memory.files.get(path) as string);
  expect(saved.format).toBe("anna-plugin-project");
  expect(saved.pluginId).toBe(SKETCHPAD_PLUGIN_ID);
  expect((await li.host.files.listProjects()).map((p) => p.name)).toEqual(["my_sketch"]);

  expect(await li.host.files.openProject()).toBeNull(); // picker cancelled

  const svgRes = await li.host.files.exportSvg("<svg/>", { target: "clipboard" });
  expect(svgRes.target).toBe("clipboard");
  expect(services.memory.clipboard).toEqual(["<svg/>"]);
  const txt = await li.host.files.exportText("hello", { target: "file", name: "note", extension: "md" });
  expect(txt.path).toBe("/memory/plugins/anna.sketchpad/proj_1/exports/note.md");
  await expect(li.host.files.exportPng({ width: 10, height: 10, draw: () => {} }, { target: "file" })).rejects.toMatchObject({ code: "ERR_IO" });

  const seeded = createMemoryHostServices({ pickFile: { name: "x.annasketch", text: services.memory.files.get(path) as string } });
  const { runtime: r2 } = makeRuntime({ services: seeded });
  const li2 = await r2.open(SKETCHPAD_PLUGIN_ID, "w");
  expect((await li2.host.files.openProject())?.pluginId).toBe(SKETCHPAD_PLUGIN_ID);
});

test("math bridge: null fallback without native backend, cached layouts with it", async () => {
  const { runtime } = makeRuntime();
  const li = await runtime.open(SKETCHPAD_PLUGIN_ID, "w");
  expect(await li.host.math.typeset("a^2")).toBeNull();
  expect(li.host.math.nativeAvailable()).toBe(false);

  let calls = 0;
  const layout: PluginMathLayout = { width: 20, height: 10, depth: 2, items: [{ d: "M0 0L1 1Z" }], texts: [{ text: "面", x: 0, y: 10, fontSize: 16 }], svg: "<svg/>" };
  const services = createMemoryHostServices();
  services.math = {
    typeset: async (tex) => {
      calls += 1;
      if (tex === "\\bad{") throw new Error("ParseError");
      return layout;
    },
  };
  const { runtime: r2 } = makeRuntime({ services });
  const li2 = await r2.open(SKETCHPAD_PLUGIN_ID, "w");
  expect(await li2.host.math.typeset("\\text{面积}=a^2")).toEqual(layout);
  expect(await li2.host.math.typeset("\\text{面积}=a^2")).toEqual(layout);
  expect(calls).toBe(1);
  expect(li2.host.math.nativeAvailable()).toBe(true);
  expect(await li2.host.math.typeset("\\bad{")).toBeNull();
  expect(await li2.host.math.typeset("x")).toEqual(layout); // a parse error does not disable the bridge
});

test("theme tokens follow the host palette and notify listeners", async () => {
  const pal = signal<NordPalette>(NORD_DARK);
  const { runtime } = makeRuntime({ palette: pal });
  const li = await runtime.open(SKETCHPAD_PLUGIN_ID, "w");
  const modes: string[] = [];
  li.host.theme.onChange((t) => modes.push(t.mode));
  const busModes: string[] = [];
  runtime.bus.subscribe({ topic: PLUGIN_BUS_TOPICS.themeChanged, pluginId: SKETCHPAD_PLUGIN_ID, handler: (m) => busModes.push((m.payload as { mode: string }).mode) });
  expect(li.host.theme.tokens().mode).toBe("dark");
  pal.set(NORD_LIGHT);
  runtime.emitThemeChanged();
  expect(li.host.theme.tokens().mode).toBe("light");
  expect(li.host.theme.tokens().colors.background).toBe(NORD_LIGHT.bgDiff);
  expect(modes).toEqual(["light"]);
  expect(busModes).toEqual(["light"]);
  expect(li.host.theme.fontSize(12)).toBe(12);

  runtime.setPanelSize(li.key, { width: 400.4, height: 300 });
  expect(li.host.panel.size()).toEqual({ width: 400, height: 300 });
});

test("a throwing mount is isolated as an error instance", async () => {
  const boom = definePlugin({
    manifest: { ...baseManifest, id: "test.boom" },
    mount: () => {
      throw new Error("kaboom");
    },
  });
  const { runtime } = makeRuntime({ plugins: [boom as AnnaPlugin] });
  const li = await runtime.open("test.boom", "w");
  expect(li.status()).toBe("error");
  expect(li.error()).toBe("kaboom");
  await expect(runtime.getSidechatContext(li.key)).rejects.toMatchObject({ code: "ERR_UNAVAILABLE" });
});

test("sketch model: labels, area, view transforms and tolerant restore", () => {
  expect(labelForSeq(0)).toBe("A");
  expect(labelForSeq(27)).toBe("B1");
  let s = emptySketch();
  s = addPoint(s, 0, 0).state;
  s = addPoint(s, 4, 0).state;
  s = addPoint(s, 0, 3).state;
  expect(polygonArea(s.points)).toBe(6);
  expect(areaTex(s.points)).toBe("\\text{面积 } S_{\\triangle ABC} = 6.00");

  const size = { width: 400, height: 300 };
  const p = worldToScreen(s.view, size, { x: 1, y: 1 });
  expect(screenToWorld(s.view, size, p)).toEqual({ x: 1, y: 1 });
  const anchor = { x: 120, y: 80 };
  const before = screenToWorld(s.view, size, anchor);
  const z = zoomAt(s, size, anchor, 2);
  const after = screenToWorld(z.view, size, anchor);
  expect(Math.abs(after.x - before.x) < 1e-9 && Math.abs(after.y - before.y) < 1e-9).toBe(true);

  const restored = deserializeSketch(serializeSketch(s));
  expect(restored.points.length).toBe(3);
  expect(addPoint(restored, 1, 1).point.label).toBe("D");
  expect(deserializeSketch({ points: [{ x: "bad" }, null], view: { zoom: 999 } }).view.zoom).toBe(6);
  expect(sketchToSvg(s, size, { background: "#000", grid: "#111", stroke: "#222", fill: "#333", point: "#444", selected: "#555", text: "#666" })).toContain("<path");
});

test("texToPlainText gives a readable fallback for formulas", () => {
  expect(texToPlainText("\\text{面积 } S_{\\triangle ABC} = 6.00")).toBe("面积 S_(△ABC) = 6.00");
  expect(texToPlainText("a^2 + b^2 = c^2")).toBe("a² + b² = c²");
  expect(texToPlainText("\\frac{a}{b}")).toBe("a/b");
});

function makeManaged(seed?: Parameters<typeof createMemoryHostServices>[0]) {
  const services = createMemoryHostServices(seed);
  const registry = new PluginRegistry();
  registry.registerBuiltin(sketchPadPlugin as AnnaPlugin);
  const prefs = new PluginPreferences(services.kv);
  const runtime = new PluginRuntime({ registry, services, prefs, palette: () => NORD_DARK, fontSizeDelta: () => 0, locale: () => "zh", persistDebounceMs: 0 });
  const manager = new PluginManager({ registry, runtime, prefs, services });
  return { services, registry, prefs, runtime, manager };
}

test("settings schema: validation, coercion and defaults", () => {
  const schema = sketchPadPlugin.manifest.settings!;
  expect(validatePluginSettingsSchema(schema)).toEqual([]);
  expect(validatePluginSettingsSchema([{ key: "a", type: "select", label: "A", default: "x", options: [{ value: "y", label: "Y" }] }])).toEqual(["settings[0].default: not one of options"]);
  expect(validatePluginSettingsSchema([{ key: "1bad", type: "color", label: "" }]).length).toBe(3);
  expect(validatePluginManifest({ ...sketchPadPlugin.manifest, settings: [{ key: "x", type: "boolean", label: "X", default: "no" }] }).ok).toBe(false);
  expect(normalizePluginSettings(schema, { pointSize: 99, labelMode: "bogus", extra: 1, showGrid: false })).toEqual({
    showGrid: false,
    snapToGrid: false,
    pointSize: 10,
    labelMode: "name",
  });
});

test("preferences + manager: enable/disable unmounts, settings reach host.settings, persist across hydrate", async () => {
  const { services, prefs, runtime, manager } = makeManaged();
  expect(manager.enabledPlugins().map((e) => e.manifest.id)).toEqual([SKETCHPAD_PLUGIN_ID]);
  const li = await runtime.open(SKETCHPAD_PLUGIN_ID, "w");
  expect(li.host.settings.values().pointSize).toBe(4.5);
  const changes: string[] = [];
  li.host.settings.onChange((_v, key) => changes.push(key));
  await manager.setSetting(SKETCHPAD_PLUGIN_ID, "pointSize", 7);
  await manager.setSetting(SKETCHPAD_PLUGIN_ID, "labelMode", "coords");
  expect(li.host.settings.get("pointSize")).toBe(7);
  expect(changes).toEqual(["pointSize", "labelMode"]);
  await expect(manager.setSetting(SKETCHPAD_PLUGIN_ID, "nope", 1)).rejects.toThrow("declares no setting");

  await runtime.sendCommand(SKETCHPAD_PLUGIN_ID, { name: "addPoint", args: { x: 1, y: 1 } });
  await manager.setEnabled(SKETCHPAD_PLUGIN_ID, false);
  expect(runtime.getInstance(li.key)).toBeUndefined(); // unmounted, state persisted first
  expect(services.memory.kv.get(pluginStorageKey(SKETCHPAD_PLUGIN_ID, "w", PLUGIN_STATE_KEY))).toBeTruthy();
  expect(manager.enabledPlugins()).toEqual([]);
  await expect(runtime.open(SKETCHPAD_PLUGIN_ID, "w")).rejects.toMatchObject({ code: "ERR_UNAVAILABLE" });

  // A fresh preferences object over the same kv sees the persisted choices.
  const prefs2 = new PluginPreferences(services.kv);
  await prefs2.hydrate([SKETCHPAD_PLUGIN_ID]);
  expect(prefs2.isEnabled(SKETCHPAD_PLUGIN_ID)).toBe(false);
  expect(prefs2.values(sketchPadPlugin.manifest).labelMode).toBe("coords");

  await manager.setEnabled(SKETCHPAD_PLUGIN_ID, true);
  await manager.resetSettings(SKETCHPAD_PLUGIN_ID);
  expect(prefs.values(sketchPadPlugin.manifest).pointSize).toBe(4.5);
  await expect(manager.uninstall(SKETCHPAD_PLUGIN_ID)).rejects.toMatchObject({ code: "ERR_INVALID" });
});

test("manager: folder plugin install validates, copies, discovers; uninstall removes package and prefs", async () => {
  const manifest = {
    ...baseManifest,
    hostApp: ANNA_PLUGIN_HOST_APP,
    id: "ext.demo-plugin",
    entry: { kind: "directory", module: "dist/index.js" },
  };
  const { services, registry, manager, prefs } = makeManaged();

  expect((await manager.installFromFiles([{ name: "index.js", text: "x" }])).ok).toBe(false);
  const noModule = await manager.installFromFiles([{ name: "anna-plugin.json", text: JSON.stringify(manifest) }]);
  expect(noModule.ok).toBe(false);
  const builtinClash = await manager.installFromFiles([
    { name: "anna-plugin.json", text: JSON.stringify({ ...manifest, id: SKETCHPAD_PLUGIN_ID }) },
    { name: "index.js", text: "x" },
  ]);
  expect(builtinClash.ok).toBe(false);

  const ok = await manager.installFromFiles([
    { name: "anna-plugin.json", text: JSON.stringify(manifest) },
    { name: "index.js", text: "export default {}" },
    { name: "icon.svg", text: "<svg/>" },
  ]);
  expect(ok).toEqual({ ok: true, id: "ext.demo-plugin", replaced: false });
  const root = "/memory/plugins/_packages/ext.demo-plugin";
  expect(services.memory.files.get(`${root}/dist/index.js`)).toBe("export default {}");
  expect(services.memory.files.has(`${root}/icon.svg`)).toBe(true);
  expect(registry.get("ext.demo-plugin")?.source).toBe("directory");
  expect(manager.enabledPlugins().map((e) => e.manifest.id)).toEqual([SKETCHPAD_PLUGIN_ID, "ext.demo-plugin"]);

  const again = await manager.installFromFiles([
    { name: "anna-plugin.json", text: JSON.stringify({ ...manifest, version: "1.1.0" }) },
    { name: "index.js", text: "v2" },
  ]);
  expect(again).toEqual({ ok: true, id: "ext.demo-plugin", replaced: true });
  expect(registry.get("ext.demo-plugin")?.manifest.version).toBe("1.1.0");
  expect(services.memory.files.has(`${root}/icon.svg`)).toBe(false);

  await prefs.setEnabled("ext.demo-plugin", false);
  await manager.uninstall("ext.demo-plugin");
  expect(registry.get("ext.demo-plugin")).toBeUndefined();
  expect([...services.memory.files.keys()].some((k) => k.startsWith(root))).toBe(false);
  expect(prefs.enabled()["ext.demo-plugin"]).toBeUndefined();

  const picked = makeManaged({ pickFiles: [{ name: "anna-plugin.json", text: JSON.stringify(manifest) }, { name: "index.js", text: "x" }] });
  expect((await picked.manager.installFromPicker())?.ok).toBe(true);
  expect(await makeManaged().manager.installFromPicker()).toBeNull();
});

test("visibility hibernation & idle workspace instance reclamation preserve state losslessly", async () => {
  const { runtime } = makeRuntime({ idleEvictMs: 30 });
  const phases: string[] = [];
  runtime.bus.subscribe({
    topic: PLUGIN_BUS_TOPICS.lifecycle,
    pluginId: SKETCHPAD_PLUGIN_ID,
    handler: (m) => {
      const p = (m.payload as { phase?: string } | undefined)?.phase;
      if (p) phases.push(p);
    },
  });

  const li = await runtime.open(SKETCHPAD_PLUGIN_ID, "ws-a");
  runtime.setPanelVisible(li.key, true, "dock");
  expect(li.host.panel.visible()).toBe(true);

  await runtime.sendCommand(SKETCHPAD_PLUGIN_ID, { name: "addPoint", args: { x: 2, y: 5 } }, { instanceKey: li.key });

  // Main window minimized/hidden: visible() flips false (pauses plugin rAF) without unmounting the docked panel.
  runtime.setHostWindowVisible(false);
  expect(li.host.panel.visible()).toBe(false);
  expect(runtime.getInstance(li.key)).toBe(li);
  await new Promise((r) => setTimeout(r, 60));
  expect(runtime.getInstance(li.key)).toBe(li);

  // Main window restored: visible() flips true immediately on the same instance.
  runtime.setHostWindowVisible(true);
  expect(li.host.panel.visible()).toBe(true);

  // Switch away from workspace (dock unmounts) -> persists & reclaims after idleEvictMs.
  runtime.setPanelVisible(li.key, false, "dock");
  expect(li.host.panel.visible()).toBe(false);
  await new Promise((r) => setTimeout(r, 80));
  expect(runtime.getInstance(li.key)).toBeUndefined();

  // Switching back to ws-a remounts & restores persisted document seamlessly with zero data loss.
  const restored = await runtime.open(SKETCHPAD_PLUGIN_ID, "ws-a");
  const state = (await runtime.sendCommand(SKETCHPAD_PLUGIN_ID, { name: "getState" }, { instanceKey: restored.key })) as {
    points: Array<{ x: number; y: number }>;
  };
  expect(state.points.length).toBe(1);
  expect(state.points[0]).toMatchObject({ x: 2, y: 5 });
  expect(phases).toContain("hide");
  expect(phases).toContain("show");
  await runtime.closeAll();
});

test(".annaplugin hostApp guard, CLI --install-plugin parser, chunk id, and PluginManager install/upgrade/uninstall lifecycle", async () => {
  expect(validatePluginManifest({ ...baseManifest, hostApp: "anna" }, { requireHostApp: true }).ok).toBe(true);
  expect(validatePluginManifest({ ...baseManifest, hostApp: "other" }, { requireHostApp: true }).ok).toBe(false);
  expect(validatePluginManifest({ ...baseManifest }, { requireHostApp: true }).ok).toBe(false);

  expect(isAnnaPluginFileName("anna-mathfield.annaplugin")).toBe(true);
  expect(isAnnaPluginFileName("foo.zip")).toBe(false);
  expect(parseInstallPluginArg(["--install-plugin", "C:\\tmp\\math.annaplugin"])).toBe("C:\\tmp\\math.annaplugin");
  expect(parseInstallPluginArg(["--install-plugin=D:\\pkg.annaplugin"])).toBe("D:\\pkg.annaplugin");
  expect(parseInstallPluginArg(["E:\\x.annaplugin"])).toBe("E:\\x.annaplugin");
  expect(parseInstallPluginArg(["--other"])).toBeNull();
  expect(buildPluginChunkId("anna.mathlab", "2.0.0-abc")).toBe("anna-plugin--anna.mathlab--2.0.0-abc.js");

  const validV1 = {
    ...baseManifest,
    hostApp: "anna",
    id: "acme.math",
    name: "Acme Math",
    version: "1.0.0",
    entry: { kind: "directory", module: "dist/index.js" },
  };
  const validV2 = { ...validV1, version: "2.0.0" };
  const wrongHost = { ...validV1, hostApp: "not-anna" };

  const bridge = createMockPluginPackageBridge({
    mockPackages: {
      "C:\\pkgs\\acme-v1.annaplugin": validV1,
      "C:\\pkgs\\acme-v2.annaplugin": validV2,
      "C:\\pkgs\\wrong.annaplugin": wrongHost,
    },
  });

  const services = createMemoryHostServices();
  const registry = new PluginRegistry();
  const prefs = new PluginPreferences(services.kv);
  const runtime = new PluginRuntime({
    registry,
    services,
    prefs,
    palette: () => NORD_DARK,
    fontSizeDelta: () => 0,
    locale: () => "zh",
    persistDebounceMs: 0,
  });
  const manager = new PluginManager({ registry, runtime, prefs, services, packages: bridge });

  // Reject wrong hostApp
  const bad = await manager.requestInstallInspection({ filePath: "C:\\pkgs\\wrong.annaplugin" });
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.code).toBe("ERR_HOST_APP_MISMATCH");
  expect(manager.pendingInstall()?.result.ok).toBe(false);
  manager.dismissPendingInstall();
  expect(manager.pendingInstall()).toBeNull();

  // Drag-and-drop valid v1 -> inspect -> confirm -> registered & enabled
  const handled = await manager.handleDroppedFiles({ uris: ["file:///C:/pkgs/acme-v1.annaplugin"] });
  expect(handled).toBe(true);
  expect(manager.pendingInstall()?.result.ok).toBe(true);
  const installed1 = await manager.confirmPendingInstall();
  expect(installed1?.ok).toBe(true);
  expect(manager.pendingInstall()).toBeNull();
  expect(registry.get("acme.math")?.manifest.version).toBe("1.0.0");
  expect(manager.enabledPlugins().map((e) => e.manifest.id)).toEqual(["acme.math"]);

  // Upgrade v1 -> v2 via inspect + confirm
  const upPreview = await manager.requestInstallInspection({ filePath: "C:\\pkgs\\acme-v2.annaplugin" });
  expect(upPreview.ok).toBe(true);
  if (upPreview.ok) {
    expect(upPreview.willUpgrade).toBe(true);
    expect(upPreview.existingVersion).toBe("1.0.0");
  }
  const installed2 = await manager.confirmPendingInstall();
  expect(installed2?.ok).toBe(true);
  if (installed2?.ok) expect(installed2.replaced).toBe(true);
  expect(registry.get("acme.math")?.manifest.version).toBe("2.0.0");

  // Disable & uninstall
  await manager.setEnabled("acme.math", false);
  expect(manager.enabledPlugins()).toEqual([]);
  await manager.uninstall("acme.math");
  expect(registry.get("acme.math")).toBeUndefined();
});

test("default open mode: normalization, option ordering, persistence across hydrate, reset and forget", async () => {
  expect(DEFAULT_PLUGIN_OPEN_MODE).toBe("docked");
  expect(normalizePluginOpenMode("window")).toBe("window");
  expect(normalizePluginOpenMode("docked")).toBe("docked");
  expect(normalizePluginOpenMode("bogus")).toBe("docked");
  expect(normalizePluginOpenMode(undefined)).toBe("docked");

  // Host Settings plugin card filters out plugin-internal theme keys and places openMode first
  const withTheme = buildPluginOptionEntries([
    {
      key: "theme",
      type: "select",
      label: "Theme",
      default: "follow",
      options: [{ value: "follow", label: "Follow" }],
    },
    {
      key: "themeMode",
      type: "select",
      label: "Theme Mode",
      default: "dark",
      options: [{ value: "dark", label: "Dark" }],
    },
    { key: "grid", type: "boolean", label: "Grid", default: true },
  ]);
  expect(withTheme.map((o) => o.key)).toEqual(["__host_openMode", "grid"]);
  expect(buildPluginOptionEntries(sketchPadPlugin.manifest.settings).map((o) => o.key)[0]).toBe("__host_openMode");
  expect(buildPluginOptionEntries(undefined).map((o) => o.key)).toEqual(["__host_openMode"]);

  // Persistence, hydration, reset & forget
  const { services, prefs, manager } = makeManaged();
  expect(manager.defaultOpenMode(SKETCHPAD_PLUGIN_ID)).toBe("docked");
  await manager.setDefaultOpenMode(SKETCHPAD_PLUGIN_ID, "window");
  expect(manager.defaultOpenMode(SKETCHPAD_PLUGIN_ID)).toBe("window");
  expect(JSON.parse(services.memory.kv.get(PLUGIN_OPEN_MODE_KEY) ?? "{}")).toEqual({ [SKETCHPAD_PLUGIN_ID]: "window" });

  // Hydrate into a fresh PluginPreferences instance over the same kv
  const prefs2 = new PluginPreferences(services.kv);
  await prefs2.hydrate([SKETCHPAD_PLUGIN_ID]);
  expect(prefs2.defaultOpenMode(SKETCHPAD_PLUGIN_ID)).toBe("window");

  // Also mutate a plugin setting, then resetSettings resets BOTH declared settings and defaultOpenMode
  await manager.setSetting(SKETCHPAD_PLUGIN_ID, "pointSize", 8);
  await manager.resetSettings(SKETCHPAD_PLUGIN_ID);
  expect(manager.defaultOpenMode(SKETCHPAD_PLUGIN_ID)).toBe("docked");
  expect(prefs.values(sketchPadPlugin.manifest).pointSize).toBe(4.5);

  // Forget drops openMode cleanly
  await manager.setDefaultOpenMode(SKETCHPAD_PLUGIN_ID, "window");
  await prefs.forget(SKETCHPAD_PLUGIN_ID);
  expect(prefs.defaultOpenMode(SKETCHPAD_PLUGIN_ID)).toBe("docked");
});

test("launchPlugin routes docked vs window mode, reuses/focuses existing window, preserves manual switch & falls back cleanly", async () => {
  const { runtime, manager } = makeManaged();
  let winAvail = true;
  const events: string[] = [];
  const openWindows = new Set<string>();
  const mockWinBackend: PluginWindowBackend = {
    available: () => winAvail,
    open: (li) => {
      events.push(`open:${li.key}`);
      openWindows.add(li.key);
    },
    focus: (key) => {
      events.push(`focus:${key}`);
    },
    close: (key) => {
      events.push(`close:${key}`);
      openWindows.delete(key);
    },
  };
  runtime.setWindowBackend(mockWinBackend);

  // 1. Default mode is docked -> opens in sidebar, does not touch window backend
  let sidebarOpens = 0;
  let sidebarToggles = 0;
  const r1 = await manager.launchPlugin(SKETCHPAD_PLUGIN_ID, {
    workspaceId: "ws-1",
    openInSidebar: () => {
      sidebarOpens += 1;
    },
  });
  expect(r1).toBe("docked");
  expect(sidebarOpens).toBe(1);
  expect(events).toEqual([]);

  // 2. Switch default open mode to "window" -> opens directly in independent window (even without 'window' capability on plugin)
  await manager.setDefaultOpenMode(SKETCHPAD_PLUGIN_ID, "window");
  const r2 = await manager.launchPlugin(SKETCHPAD_PLUGIN_ID, {
    workspaceId: "ws-1",
    openInSidebar: () => {
      sidebarOpens += 1;
    },
  });
  expect(r2).toBe("window");
  expect(sidebarOpens).toBe(1); // sidebar untouched
  expect(openWindows.size).toBe(1);
  expect(manager.hasOpenWindow(SKETCHPAD_PLUGIN_ID)).toBe(true);
  expect(events).toEqual([`open:${SKETCHPAD_PLUGIN_ID}@ws-1`]);

  // Plugin code calling host.window.detach() without declaring capability 'window' is still guarded
  const li = runtime.getInstance(`${SKETCHPAD_PLUGIN_ID}@ws-1`)!;
  expect(() => li.host.window.detach()).toThrow("capability");

  // 3. Launching again focuses existing window instead of opening a duplicate/orphan window
  const r3 = await manager.launchPlugin(SKETCHPAD_PLUGIN_ID, {
    workspaceId: "ws-1",
    openInSidebar: () => {
      sidebarOpens += 1;
    },
    toggleInSidebar: () => {
      sidebarToggles += 1;
    },
    isActiveDockedInSidebar: false,
  });
  expect(r3).toBe("window");
  expect(openWindows.size).toBe(1);
  expect(sidebarToggles).toBe(0);
  expect(events).toEqual([`open:${SKETCHPAD_PLUGIN_ID}@ws-1`, `focus:${SKETCHPAD_PLUGIN_ID}@ws-1`]);

  // 4. Manual switch back to docked & back to window continues to work
  expect(runtime.setWindowMode(li.key, "docked", { byHost: true })).toBe(true);
  expect(li.windowMode()).toBe("docked");
  expect(manager.hasOpenWindow(SKETCHPAD_PLUGIN_ID)).toBe(false);
  expect(openWindows.size).toBe(0);

  // If currently manually docked & visible in sidebar, TopBar toggle closes sidebar cleanly
  const r4 = await manager.launchPlugin(SKETCHPAD_PLUGIN_ID, {
    workspaceId: "ws-1",
    openInSidebar: () => {
      sidebarOpens += 1;
    },
    toggleInSidebar: () => {
      sidebarToggles += 1;
    },
    isActiveDockedInSidebar: true,
  });
  expect(r4).toBe("docked");
  expect(sidebarToggles).toBe(1);

  // 5. Fallback to sidebar when desktop window backend is unavailable
  winAvail = false;
  const r5 = await manager.launchPlugin(SKETCHPAD_PLUGIN_ID, {
    workspaceId: "ws-1",
    openInSidebar: () => {
      sidebarOpens += 1;
    },
  });
  expect(r5).toBe("docked");
  expect(sidebarOpens).toBe(2);

  await runtime.closeAll();
});

test("plugin one-click auto-update, picker overwrite update, and module hot-reload preserve user settings & workspace data", async () => {
  const pkgPath = "C:\\projects\\math\\dist\\plugins\\acme-math.annaplugin";
  const manifestV1 = {
    ...baseManifest,
    hostApp: ANNA_PLUGIN_HOST_APP,
    id: "acme.hotmath",
    name: "Hot Math",
    version: "1.0.0",
    capabilities: ["storage", "window"],
    entry: { kind: "directory", module: "dist/index.js" },
    settings: [{ key: "snap", type: "boolean", label: "Snap", default: true }],
  };
  const manifestV2 = { ...manifestV1, version: "1.1.0" };
  const manifestV3 = { ...manifestV1, version: "1.2.0" };

  const bridge = createMockPluginPackageBridge({
    mockPackages: {
      [pkgPath]: manifestV1,
    },
  });

  let pickedPayload: { name: string; bytes: Uint8Array } | null = null;
  let pickCount = 0;
  const baseServices = createMemoryHostServices();
  const services = {
    ...baseServices,
    picker: {
      ...baseServices.picker,
      pickPackageFile: async () => {
        pickCount += 1;
        return pickedPayload;
      },
    },
  };

  const registry = new PluginRegistry();
  const loadedRevisions: string[] = [];
  const restoredStates: unknown[] = [];
  let liveStateValue = "initial";

  registry.setExternalLoader(async (manifest, _dir, revision) => {
    loadedRevisions.push(`${manifest.version}@${revision ?? ""}`);
    return definePlugin({
      manifest,
      stateSchemaVersion: 1,
      mount: () => {
        let docText = liveStateValue;
        return {
          Panel: () => null,
          serialize: () => ({ docText }),
          restore: (data) => {
            restoredStates.push(data);
            if (data && typeof data === "object" && "docText" in data) {
              docText = String((data as { docText: unknown }).docText);
              liveStateValue = docText;
            }
          },
        };
      },
    });
  });

  const prefs = new PluginPreferences(services.kv);
  const runtime = new PluginRuntime({
    registry,
    services,
    prefs,
    palette: () => NORD_DARK,
    fontSizeDelta: () => 0,
    locale: () => "zh",
    persistDebounceMs: 0,
  });

  const openWins = new Set<string>();
  runtime.setWindowBackend({
    available: () => true,
    open: (li) => {
      openWins.add(li.key);
    },
    close: (key) => {
      openWins.delete(key);
    },
    focus: () => {},
  });

  const manager = new PluginManager({ registry, runtime, prefs, services, packages: bridge });

  // 1. Install v1 from local path -> records sourcePath & sourceSha256
  const ins1 = await manager.installPackage({ filePath: pkgPath });
  expect(ins1.ok).toBe(true);
  expect(registry.get("acme.hotmath")?.sourcePath).toBe(pkgPath);
  expect(registry.get("acme.hotmath")?.status).toBe("ready");
  expect(loadedRevisions).toHaveLength(1);

  // Customize user settings, default open mode, and live workspace state (in detached window)
  await manager.setSetting("acme.hotmath", "snap", false);
  await manager.setDefaultOpenMode("acme.hotmath", "window");
  await services.kv.setItem(pluginStorageKey("acme.hotmath", "ws-1", "customKey"), "keep-me");
  liveStateValue = "user-canvas-drawing-42";
  const openedWin = await runtime.openInWindow("acme.hotmath", "ws-1");
  expect(openedWin).toBe(true);
  expect(openWins.has("acme.hotmath@ws-1")).toBe(true);

  // 2. Check updates before rebuild -> hasUpdate = false
  const chk0 = await manager.checkUpdates();
  expect(chk0.updates[0]?.hasUpdate).toBe(false);
  expect(manager.hasUpdate("acme.hotmath")).toBe(false);

  // 3. Simulate rebuilding local .annaplugin at sourcePath -> checkUpdates detects update
  bridge.registerMockPackage(pkgPath, manifestV2);
  const chk1 = await manager.checkUpdates();
  expect(chk1.updates[0]?.hasUpdate).toBe(true);
  expect(chk1.updates[0]?.candidateVersion).toBe("1.1.0");
  expect(manager.hasUpdate("acme.hotmath")).toBe(true);
  expect(manager.availableUpdateCount()).toBe(1);

  // 4. Detection-based updatePlugin() detects & auto-updates from sourcePath WITHOUT opening file picker,
  //    hot-reloads new revision, NEVER auto-reopens the detached window, and preserves ALL user settings & KV state!
  const up1 = await manager.updatePlugin("acme.hotmath");
  expect(up1.status).toBe("updated");
  if (up1.status === "updated") {
    expect(up1.origin).toBe("auto");
    expect(up1.reloaded).toBe(true);
    expect(up1.plugin.manifest.version).toBe("1.1.0");
  }
  expect(pickCount).toBe(0);
  expect(manager.hasUpdate("acme.hotmath")).toBe(false);
  expect(loadedRevisions).toHaveLength(2);
  expect(loadedRevisions[1]).not.toBe(loadedRevisions[0]);
  // Never auto-open or reopen any plugin window after update
  expect(openWins.has("acme.hotmath@ws-1")).toBe(false);
  expect(manager.settingsValues("acme.hotmath").snap).toBe(false);
  expect(manager.defaultOpenMode("acme.hotmath")).toBe("window");
  expect(await services.kv.getItem(pluginStorageKey("acme.hotmath", "ws-1", "customKey"))).toBe("keep-me");
  // Manually opening again restores persisted live workspace state seamlessly
  const reopenedManually = await runtime.openInWindow("acme.hotmath", "ws-1");
  expect(reopenedManually).toBe(true);
  expect(restoredStates[restoredStates.length - 1]).toEqual({ docText: "user-canvas-drawing-42" });

  // 5. When no update is detected, updatePlugin() reports "up_to_date" directly WITHOUT opening file picker
  pickedPayload = {
    name: "acme-hotmath-v3.annaplugin",
    bytes: new TextEncoder().encode(JSON.stringify(manifestV3)),
  };
  const up2 = await manager.updatePlugin("acme.hotmath");
  expect(up2).toEqual({ status: "up_to_date", version: "1.1.0" });
  expect(pickCount).toBe(0);
  expect(loadedRevisions).toHaveLength(2);

  // 6. When local artifact updates again without prior checkUpdates(), clicking updatePlugin() detects & installs directly
  bridge.registerMockPackage(pkgPath, manifestV3);
  const up3 = await manager.updatePlugin("acme.hotmath");
  expect(up3.status).toBe("updated");
  if (up3.status === "updated") {
    expect(up3.origin).toBe("auto");
    expect(up3.reloaded).toBe(true);
    expect(up3.plugin.manifest.version).toBe("1.2.0");
  }
  expect(pickCount).toBe(0);
  expect(openWins.has("acme.hotmath@ws-1")).toBe(false);
  expect(loadedRevisions).toHaveLength(3);
  expect(manager.settingsValues("acme.hotmath").snap).toBe(false);
  expect(manager.defaultOpenMode("acme.hotmath")).toBe("window");
  expect(await services.kv.getItem(pluginStorageKey("acme.hotmath", "ws-1", "customKey"))).toBe("keep-me");

  await runtime.closeAll();
});

test("host.agents exposes A-Z enabled CLI providers & visible models and syncs live with Settings -> Providers toggles", async () => {
  const store = createAnnaStore({ demoMode: true });
  const registry = new PluginRegistry();
  const services = createMemoryHostServices();
  const palette = signal<NordPalette>(NORD_DARK);
  const delta = signal(0);
  const locale = signal<"zh" | "en">("zh");

  let capturedHost: AnnaPluginHostApi | null = null;
  const probePlugin = definePlugin({
    manifest: {
      id: "acme.modelpicker",
      name: "ModelPicker Probe",
      version: "1.0.0",
      protocol: 1,
      icon: { kind: "builtin", name: "widget" },
      description: "Verifies host.agents provider catalog sync",
      capabilities: ["agents", "bus"],
      entry: { kind: "builtin" },
    },
    mount: (host) => {
      capturedHost = host;
      return { Panel: () => null as never };
    },
  });
  registry.registerBuiltin(probePlugin);

  const runtime = new PluginRuntime({
    registry,
    services,
    palette,
    fontSizeDelta: delta,
    locale,
    agents: store.pluginAgents,
  });

  const li = await runtime.open("acme.modelpicker", "anna");
  expect(capturedHost).not.toBeNull();
  const agentsApi = capturedHost!.agents;

  // 1. Initial catalog: enabled & healthy CLIs sorted strictly A-Z by display name
  const snap0 = agentsApi.getProviderCatalog();
  expect(snap0.sortOrder).toBe("alpha-asc");
  const initialProviders = agentsApi.getEnabledProviders();
  expect(initialProviders.map((p) => p.name)).toEqual(["Antigravity", "Claude Code", "Codex", "OpenCode"]);
  expect(initialProviders.map((p) => p.id)).toEqual(["antigravity", "claude", "codex", "opencode"]);

  // Models are visible-only and preserve A-Z provider ordering
  const allModels0 = agentsApi.listModels();
  expect(allModels0.length).toBeGreaterThan(0);
  expect(allModels0.every((m) => m.visibleInPicker)).toBe(true);
  const claudeModels0 = agentsApi.listModels("claude");
  expect(claudeModels0.length).toBeGreaterThan(0);
  expect(claudeModels0.every((m) => m.providerId === "claude")).toBe(true);

  // 2. Real-time subscription: disabling a CLI in Settings -> Providers immediately hides it & bumps revision
  const changes: Array<{ rev: number; ids: string[] }> = [];
  const off = agentsApi.onProvidersChange((snap) => {
    changes.push({ rev: snap.revision, ids: snap.enabledProviders.map((p) => p.id) });
  });

  // Unrelated settings update must NOT fire spurious notifications or bump revision
  store.setUiAnimationsEnabled(false);
  expect(changes).toHaveLength(0);
  expect(agentsApi.getProviderCatalog().revision).toBe(snap0.revision);

  // Disable Claude Code -> immediately removed from getEnabledProviders() & listModels()
  store.updateProvider("claude", { enabled: false });
  expect(changes).toHaveLength(1);
  expect(changes[0]!.ids).toEqual(["antigravity", "codex", "opencode"]);
  expect(agentsApi.getEnabledProviders().map((p) => p.id)).toEqual(["antigravity", "codex", "opencode"]);
  expect(agentsApi.listModels("claude")).toEqual([]);
  expect(agentsApi.listModels().some((m) => m.providerId === "claude")).toBe(false);

  // Hide a single model on Codex -> immediately filtered from listModels()
  const codexFirst = agentsApi.listModels("codex")[0]!;
  store.toggleModelVisibility("codex", codexFirst.id);
  expect(changes).toHaveLength(2);
  expect(agentsApi.listModels("codex").some((m) => m.id === codexFirst.id)).toBe(false);

  // Re-enable Claude Code -> restored in exact A-Z order
  store.updateProvider("claude", { enabled: true });
  expect(changes).toHaveLength(3);
  expect(changes[2]!.ids).toEqual(["antigravity", "claude", "codex", "opencode"]);
  expect(agentsApi.getEnabledProviders().map((p) => p.name)).toEqual(["Antigravity", "Claude Code", "Codex", "OpenCode"]);

  // Bus event emission via runtime.emitProvidersChanged()
  const busEvents: unknown[] = [];
  capturedHost!.bus.subscribe(PLUGIN_BUS_TOPICS.providersChanged, (msg) => busEvents.push(msg.payload));
  runtime.emitProvidersChanged();
  expect(busEvents).toHaveLength(1);
  expect(busEvents[0]).toEqual({
    sortOrder: "alpha-asc",
    enabledProviderIds: ["antigravity", "claude", "codex", "opencode"],
    revision: agentsApi.getProviderCatalog().revision,
  });

  // 3. Closing plugin instance auto-unsubscribes listeners (no leaks)
  const countBeforeClose = changes.length;
  await runtime.close(li.key);
  store.updateProvider("codex", { enabled: false });
  expect(changes).toHaveLength(countBeforeClose);
  off();
});

test("plugin shortcut protocol normalizes, validates, rejects reserved/modifierless combos, and resolves manifest.defaultShortcut conflicts", () => {
  expect(normalizePluginShortcut("Shift+Ctrl+M")).toBe("ctrl+shift+m");
  expect(normalizePluginShortcut("mod+shift+g")).toBe("ctrl+shift+g");
  expect(normalizePluginShortcut("Alt+Shift+P")).toBe("alt+shift+p");
  expect(normalizePluginShortcut("F8")).toBe("f8");
  expect(formatPluginShortcutDisplay("ctrl+shift+m")).toBe("Ctrl+Shift+M");
  expect(formatPluginShortcutDisplay("alt+shift+f8")).toBe("Alt+Shift+F8");

  expect(validatePluginShortcut("m")).toEqual({ ok: false, reason: "modifier_required" });
  expect(validatePluginShortcut("shift+m")).toEqual({ ok: false, reason: "modifier_required" });
  expect(validatePluginShortcut("Ctrl+Q")).toEqual({ ok: false, reason: "reserved" });
  expect(validatePluginShortcut("Ctrl+C")).toEqual({ ok: false, reason: "reserved" });
  expect(validatePluginShortcut("Alt+F4")).toEqual({ ok: false, reason: "reserved" });
  expect(validatePluginShortcut("F11")).toEqual({ ok: false, reason: "reserved" });

  // KeyEvent recorder conversion
  expect(pluginShortcutFromKeyEvent({ key: "Escape" })).toEqual({ kind: "cancel" });
  expect(pluginShortcutFromKeyEvent({ key: "Backspace" })).toEqual({ kind: "clear" });
  expect(pluginShortcutFromKeyEvent({ key: "Control", code: "ControlLeft", modifiers: { ctrl: true } })).toEqual({
    kind: "modifier_only",
  });
  expect(
    pluginShortcutFromKeyEvent({
      key: "M",
      code: "KeyM",
      modifiers: { ctrl: true, shift: true },
    }),
  ).toEqual({ kind: "shortcut", shortcut: "ctrl+shift+m" });
  expect(pluginShortcutFromKeyEvent({ key: "a", code: "KeyA", modifiers: {} })).toEqual({
    kind: "invalid",
    reason: "modifier_required",
  });
  expect(pluginShortcutFromKeyEvent({ key: "c", code: "KeyC", modifiers: { ctrl: true } })).toEqual({
    kind: "invalid",
    reason: "reserved",
  });

  // Manifest validation accepts valid defaultShortcut and rejects invalid/reserved values
  const baseManifest = {
    id: "acme.mathfield",
    name: "MathField",
    version: "1.0.0",
    protocol: 1,
    icon: { kind: "builtin", name: "widget" },
    description: "Math workspace",
    capabilities: ["window"],
    entry: { kind: "builtin" },
  };
  expect(validatePluginManifest({ ...baseManifest, defaultShortcut: "Ctrl+Shift+M" }).ok).toBe(true);
  expect(validatePluginManifest({ ...baseManifest, defaultShortcut: "Ctrl+Q" }).ok).toBe(false);
  expect(validatePluginManifest({ ...baseManifest, defaultShortcut: "m" }).ok).toBe(false);

  // Resolution precedence: custom overrides win > explicit clear suppresses default > non-conflicting defaults
  const entries = [
    { id: "acme.math", defaultShortcut: "Ctrl+Shift+M" },
    { id: "acme.graph", defaultShortcut: "Ctrl+Shift+M" },
    { id: "acme.notes", defaultShortcut: "Alt+Shift+N" },
  ];
  const resolvedDefault = resolveEffectivePluginShortcuts(entries, {});
  expect(resolvedDefault["acme.math"]).toEqual({ shortcut: "ctrl+shift+m", source: "default" });
  expect(resolvedDefault["acme.graph"]).toEqual({
    shortcut: null,
    source: "conflict_default",
    conflictWith: "acme.math",
  });
  expect(resolvedDefault["acme.notes"]).toEqual({ shortcut: "alt+shift+n", source: "default" });

  // Clearing acme.math frees Ctrl+Shift+M for acme.graph while keeping acme.math cleared
  const resolvedAfterClear = resolveEffectivePluginShortcuts(entries, { "acme.math": null });
  expect(resolvedAfterClear["acme.math"]).toEqual({ shortcut: null, source: "cleared" });
  expect(resolvedAfterClear["acme.graph"]).toEqual({ shortcut: "ctrl+shift+m", source: "default" });

  // Conflict detection reports exact owner
  expect(findPluginShortcutConflict("acme.notes", "ctrl+shift+m", entries, {})).toEqual({
    conflictPluginId: "acme.math",
  });
  expect(findPluginShortcutConflict("acme.math", "ctrl+shift+m", entries, {})).toBeNull();
});

test("PluginPreferences + PluginManager persist shortcuts, enforce conflicts, clear defaults, and launch/focus windows", async () => {
  const services = createMemoryHostServices();
  const registry = new PluginRegistry();
  const pluginA = definePlugin({
    manifest: {
      id: "acme.alpha",
      name: "Alpha",
      version: "1.0.0",
      protocol: 1,
      icon: { kind: "builtin", name: "widget" },
      description: "Alpha",
      capabilities: ["window"],
      defaultShortcut: "Ctrl+Shift+M",
      entry: { kind: "builtin" },
    },
    mount: () => ({ Panel: () => null }),
  });
  const pluginB = definePlugin({
    manifest: {
      id: "acme.beta",
      name: "Beta",
      version: "1.0.0",
      protocol: 1,
      icon: { kind: "builtin", name: "star" },
      description: "Beta",
      capabilities: ["window"],
      entry: { kind: "builtin" },
    },
    mount: () => ({ Panel: () => null }),
  });
  registry.registerBuiltin(pluginA);
  registry.registerBuiltin(pluginB);

  const prefs = new PluginPreferences(services.kv);
  const runtime = new PluginRuntime({
    prefs,
    registry,
    services,
    palette: signal<NordPalette>(NORD_DARK),
    fontSizeDelta: signal(0),
    locale: signal<"zh" | "en">("zh"),
  });
  const events: string[] = [];
  const winBackend: PluginWindowBackend = {
    available: () => true,
    open: (li) => events.push(`open:${li.key}`),
    focus: (key) => events.push(`focus:${key}`),
    close: (key) => events.push(`close:${key}`),
  };
  runtime.setWindowBackend(winBackend);
  const manager = new PluginManager({ registry, runtime, prefs, services });

  // 1. Default shortcut takes effect immediately when unclaimed
  expect(manager.shortcutOf("acme.alpha")).toEqual({ shortcut: "ctrl+shift+m", source: "default" });
  expect(manager.shortcutOf("acme.beta")).toEqual({ shortcut: null, source: "none" });

  // 2. Assigning conflicting shortcut to Beta is rejected without clobbering Alpha
  expect(await manager.setShortcut("acme.beta", "Ctrl+Shift+M")).toEqual({
    ok: false,
    reason: "conflict",
    conflictPluginId: "acme.alpha",
  });

  // 3. Assigning unique shortcut to Beta persists to KV and hydrates cleanly on restart
  expect(await manager.setShortcut("acme.beta", "Alt+Shift+G")).toEqual({
    ok: true,
    shortcut: "alt+shift+g",
  });
  expect(await manager.setShortcut("acme.alpha", null)).toEqual({ ok: true, shortcut: null });
  expect(manager.shortcutOf("acme.alpha")).toEqual({ shortcut: null, source: "cleared" });
  const rawSaved = await services.kv.getItem(PLUGIN_SHORTCUTS_KEY);
  expect(JSON.parse(rawSaved!)).toEqual({ "acme.beta": "alt+shift+g", "acme.alpha": null });

  const reloadedPrefs = new PluginPreferences(services.kv);
  await reloadedPrefs.hydrate(["acme.alpha", "acme.beta"]);
  expect(reloadedPrefs.shortcutOverride("acme.beta")).toBe("alt+shift+g");
  expect(reloadedPrefs.shortcutOverride("acme.alpha")).toBeNull();

  // 4. launchPluginFromShortcut opens window first time, focuses/brings to front on second press
  let sidebarOpens = 0;
  const r1 = await manager.launchPluginFromShortcut("acme.beta", {
    workspaceId: "ws-1",
    openInSidebar: () => {
      sidebarOpens += 1;
    },
  });
  expect(r1).toBe("window");
  expect(events).toEqual(["open:acme.beta@ws-1"]);

  // Even from another workspace, pressing shortcut focuses the already-open window without duplicates
  const r2 = await manager.launchPluginFromShortcut("acme.beta", {
    workspaceId: "ws-2",
    openInSidebar: () => {
      sidebarOpens += 1;
    },
  });
  expect(r2).toBe("window");
  expect(events).toEqual(["open:acme.beta@ws-1", "focus:acme.beta@ws-1"]);
  expect(sidebarOpens).toBe(0);

  // Disabled plugin ignores shortcut trigger
  await manager.setEnabled("acme.beta", false);
  const r3 = await manager.launchPluginFromShortcut("acme.beta", {
    workspaceId: "ws-1",
    openInSidebar: () => {
      sidebarOpens += 1;
    },
  });
  expect(r3).toBe("ignored");

  // Resetting Alpha restores manifest.defaultShortcut
  await manager.resetSettings("acme.alpha");
  expect(manager.shortcutOf("acme.alpha")).toEqual({ shortcut: "ctrl+shift+m", source: "default" });

  await runtime.closeAll();
});

test("host.skills enforces 'skills' capability, bridges full skills.* operations, syncs catalog events, and opens SKILL.md with title", async () => {
  const sampleEntry = (overrides: Partial<SkillCatalogEntryDTO> = {}): SkillCatalogEntryDTO => ({
    id: "mskill_agent_reach",
    slug: "agent-reach",
    name: "agent-reach",
    description: "Read web content across platforms.",
    managed: true,
    readOnly: false,
    enabled: true,
    source: "anna-managed",
    originKind: "local_dir",
    canonicalPath: "C:\\Users\\demo\\.anna\\skills\\agent-reach",
    skillMdPath: "C:\\Users\\demo\\.anna\\skills\\agent-reach\\SKILL.md",
    skillMdSha256: "sha-1",
    scope: "global",
    bindings: { groupIds: [], projectIds: [], subAgentIds: [] },
    groupId: null,
    tags: ["web"],
    cliTargets: ["antigravity", "codex", "opencode"],
    cliSyncStates: [
      { cli: "antigravity", targeted: true, active: true, linkMode: "junction", targetPath: null },
    ],
    hasScripts: false,
    hasOpenAiYaml: false,
    allowImplicitInvocation: true,
    updateAvailable: false,
    duplicateLocations: [],
    healthIssues: [],
    sizeBytes: 1200,
    updatedAt: 1000,
    ...overrides,
  });

  const makeSnap = (
    rev: number,
    entries: SkillCatalogEntryDTO[],
    groups: SkillGroupDTO[] = [],
  ): SkillCatalogSnapshotDTO => ({
    revision: rev,
    catalogHash: `hash-${rev}`,
    annaSkillsDir: "C:\\Users\\demo\\.anna\\skills",
    entries,
    groups,
    allTags: Array.from(new Set(entries.flatMap((e) => e.tags))),
    summary: {
      total: entries.length,
      enabled: entries.filter((e) => e.enabled).length,
      managed: entries.filter((e) => e.managed).length,
      updatesAvailable: entries.filter((e) => e.updateAvailable).length,
      issuesCount: 0,
      reclaimableDuplicateBytes: 0,
    },
    scannedAt: 1000 + rev,
  });

  // 1. Manifest validation accepts capability "skills"
  expect(
    validatePluginManifest({
      ...baseManifest,
      id: "anna.skillbro",
      capabilities: ["skills", "window", "storage"],
    }).ok,
  ).toBe(true);

  const catalogSig = signal<SkillCatalogSnapshotDTO | null>(makeSnap(1, [sampleEntry()]));
  const calls: Array<{ op: string; payload?: unknown }> = [];

  const bridge = createStorePluginSkillsBridge({
    available: () => true,
    getCatalog: () => catalogSig(),
    refreshCatalog: async (options) => {
      calls.push({ op: "refreshCatalog", payload: options });
      return catalogSig();
    },
    inspect: async (skillId, projectId): Promise<SkillDetailDTO> => {
      calls.push({ op: "inspect", payload: { skillId, projectId } });
      return {
        entry: sampleEntry({ id: skillId }),
        bodyMd: "# Agent Reach\nBody",
        rawFrontmatter: "name: agent-reach",
        files: [{ relPath: "SKILL.md", sizeBytes: 120, kind: "entrypoint" }],
        totalFolderBytes: 120,
        securityScan: {
          highestRisk: "none",
          requiresDecisionApproval: false,
          executableFiles: [],
          declaredMcpDependencies: [],
          risks: [],
        },
      };
    },
    create: async (input) => {
      calls.push({ op: "create", payload: input });
      const created = sampleEntry({ id: "mskill_new", slug: input.slug ?? "new-skill", name: input.name });
      const next = makeSnap(2, [...(catalogSig()?.entries ?? []), created], catalogSig()?.groups ?? []);
      catalogSig.set(next);
      bridge.notifyCatalogChanged(next);
      return { created, catalog: next };
    },
    update: async (input) => {
      calls.push({ op: "update", payload: input });
      const updated = sampleEntry({
        id: input.skillId,
        enabled: input.enabled ?? true,
        scope: input.scope ?? "global",
        bindings: input.bindings ?? { groupIds: [], projectIds: [], subAgentIds: [] },
        cliTargets: input.cliTargets ?? ["antigravity", "codex", "opencode"],
      });
      const next = makeSnap(3, [updated], catalogSig()?.groups ?? []);
      catalogSig.set(next);
      bridge.notifyCatalogChanged(next);
      return { updated, catalog: next };
    },
    delete: async (skillId) => {
      calls.push({ op: "delete", payload: { skillId } });
      const next = makeSnap(4, [], catalogSig()?.groups ?? []);
      catalogSig.set(next);
      bridge.notifyCatalogChanged(next);
      return { deletedId: skillId, trashPath: "C:\\Users\\demo\\.anna\\skills\\.trash\\x", catalog: next };
    },
    previewImport: async (input): Promise<SkillImportPreviewResultDTO> => {
      calls.push({ op: "previewImport", payload: input });
      return {
        sourceKind: input.sourceKind,
        resolvedSource: input.source,
        candidates: [],
        securityScan: {
          highestRisk: "none",
          requiresDecisionApproval: false,
          executableFiles: [],
          declaredMcpDependencies: [],
          risks: [],
        },
      };
    },
    import: async (input) => {
      calls.push({ op: "import", payload: input });
      const imported = [sampleEntry({ id: "mskill_imp", slug: "imported" })];
      const next = makeSnap(5, imported, catalogSig()?.groups ?? []);
      catalogSig.set(next);
      bridge.notifyCatalogChanged(next);
      return { imported, catalog: next };
    },
    adoptExternal: async (input) => {
      calls.push({ op: "adoptExternal", payload: input });
      const adopted = sampleEntry({ id: input.skillId, managed: true });
      const next = makeSnap(6, [adopted], catalogSig()?.groups ?? []);
      catalogSig.set(next);
      return { adopted, reclaimedBytes: 4096, catalog: next };
    },
    sync: async (skillId) => {
      calls.push({ op: "sync", payload: { skillId } });
      return { repairedLinks: 2, removedDangling: 1, catalog: catalogSig()! };
    },
    reload: async (options): Promise<SkillReloadResultDTO> => {
      calls.push({ op: "reload", payload: options });
      return {
        catalog: catalogSig()!,
        repairedLinks: 0,
        removedDangling: 0,
        reloadedScopeKeys: ["anna"],
        markedRunningScopeKeys: [],
        catalogHashChanged: true,
      };
    },
    checkUpdates: async (skillId): Promise<{ checked: number; updates: SkillUpdateCheckItemDTO[] }> => {
      calls.push({ op: "checkUpdates", payload: { skillId } });
      return { checked: 1, updates: [] };
    },
    upgrade: async (skillId) => {
      calls.push({ op: "upgrade", payload: { skillId } });
      return { upgraded: sampleEntry({ id: skillId }), previousSha256: "sha-1", catalog: catalogSig()! };
    },
    setWatchLease: async (active, leaseMs) => {
      calls.push({ op: "setWatchLease", payload: { active, leaseMs } });
    },
    listGroups: async () => {
      calls.push({ op: "listGroups" });
      return catalogSig()?.groups ?? [];
    },
    createGroup: async (input) => {
      calls.push({ op: "createGroup", payload: input });
      const group: SkillGroupDTO = {
        id: "sgrp_1",
        name: input.name,
        color: input.color ?? null,
        sortOrder: 0,
        createdAt: 1,
        updatedAt: 1,
      };
      const next = makeSnap(7, catalogSig()?.entries ?? [], [group]);
      catalogSig.set(next);
      bridge.notifyCatalogChanged(next);
      return { group, catalog: next };
    },
    updateGroup: async (input) => {
      calls.push({ op: "updateGroup", payload: input });
      const group: SkillGroupDTO = {
        id: input.groupId,
        name: input.name ?? "Renamed",
        color: input.color ?? null,
        sortOrder: input.sortOrder ?? 0,
        createdAt: 1,
        updatedAt: 2,
      };
      const next = makeSnap(8, catalogSig()?.entries ?? [], [group]);
      catalogSig.set(next);
      return { group, catalog: next };
    },
    deleteGroup: async (groupId) => {
      calls.push({ op: "deleteGroup", payload: { groupId } });
      const next = makeSnap(9, catalogSig()?.entries ?? [], []);
      catalogSig.set(next);
      return { deletedId: groupId, catalog: next };
    },
    setTags: async (skillId, tags) => {
      calls.push({ op: "setTags", payload: { skillId, tags } });
      const updated = sampleEntry({ id: skillId, tags });
      const next = makeSnap(10, [updated], catalogSig()?.groups ?? []);
      catalogSig.set(next);
      return { updated, catalog: next };
    },
    openSkillMd: async (path, title) => {
      calls.push({ op: "openSkillMd", payload: { path, title } });
      return true;
    },
    openInIde: async (canonicalPath) => {
      calls.push({ op: "openInIde", payload: { canonicalPath } });
    },
    revealFolder: async (canonicalPath) => {
      calls.push({ op: "revealFolder", payload: { canonicalPath } });
    },
  });

  const registry = new PluginRegistry();
  const services = createMemoryHostServices();
  const palette = signal<NordPalette>(NORD_DARK);
  const delta = signal(0);
  const locale = signal<"zh" | "en">("zh");

  let skillBroHost: AnnaPluginHostApi | null = null;
  let unprivilegedHost: AnnaPluginHostApi | null = null;

  registry.registerBuiltin(
    definePlugin({
      manifest: {
        ...baseManifest,
        id: "anna.skillbro",
        name: "SkillBro",
        capabilities: ["skills", "bus"],
      },
      mount: (host) => {
        skillBroHost = host;
        return { Panel: () => null as never };
      },
    }),
  );
  registry.registerBuiltin(
    definePlugin({
      manifest: {
        ...baseManifest,
        id: "acme.unprivileged",
        name: "NoSkills",
        capabilities: ["storage"],
      },
      mount: (host) => {
        unprivilegedHost = host;
        return { Panel: () => null as never };
      },
    }),
  );

  const runtime = new PluginRuntime({
    registry,
    services,
    palette,
    fontSizeDelta: delta,
    locale,
    skills: bridge satisfies PluginSkillsBackend,
  });

  // 2. Capability gate: plugin without 'skills' sees available=false and gets ERR_CAPABILITY
  const liUnpriv = await runtime.open("acme.unprivileged", "anna");
  expect(unprivilegedHost).not.toBeNull();
  expect(unprivilegedHost!.skills.available()).toBe(false);
  expect(() => unprivilegedHost!.skills.getCatalog()).toThrow(/did not declare capability 'skills'/);
  await expect(unprivilegedHost!.skills.refreshCatalog()).rejects.toThrow(/did not declare capability 'skills'/);
  await expect(unprivilegedHost!.skills.delete("mskill_agent_reach")).rejects.toThrow(
    /did not declare capability 'skills'/,
  );
  await runtime.close(liUnpriv.key);

  // 3. Privileged plugin has full typed access to catalog, inspect, CRUD, import, groups, tags & reader
  const liSkillBro = await runtime.open("anna.skillbro", "anna");
  runtime.setPanelVisible(liSkillBro.key, true);
  expect(skillBroHost).not.toBeNull();
  const api = skillBroHost!.skills;
  expect(api.available()).toBe(true);
  expect(api.getCatalog()?.revision).toBe(1);

  const receivedRevs: number[] = [];
  api.onCatalogChange((snap) => receivedRevs.push(snap.revision));

  await api.refreshCatalog({ force: true });
  const detail = await api.inspect("mskill_agent_reach");
  expect(detail.bodyMd).toContain("Agent Reach");

  const created = await api.create({
    name: "My Skill",
    description: "Helps with tasks",
    bodyMd: "# Body",
    tags: ["dev"],
  });
  expect(created.created.name).toBe("My Skill");
  expect(receivedRevs).toContain(2);

  await api.update({
    skillId: "mskill_agent_reach",
    enabled: false,
    scope: "targeted",
    bindings: { groupIds: [], projectIds: ["proj_1"], subAgentIds: [] },
    cliTargets: ["antigravity", "codex"],
  });
  await api.previewImport({ sourceKind: "github", source: "owner/repo" });
  await api.import({ sourceKind: "github", source: "owner/repo" });
  await api.adoptExternal({ skillId: "disc:global-agents:anatomy", dedupeDuplicates: true });
  await api.sync("mskill_agent_reach");
  await api.reload({ forceRefresh: true });
  await api.checkUpdates();
  await api.upgrade("mskill_agent_reach");
  await api.setWatchLease(true, 60_000);
  await api.createGroup({ name: "Frontend", color: "#88c0d0" });
  expect((await api.listGroups()).length).toBe(1);
  await api.updateGroup({ groupId: "sgrp_1", name: "FE Core" });
  await api.setTags("mskill_agent_reach", ["web", "mcp"]);
  await api.deleteGroup("sgrp_1");
  await api.delete("mskill_agent_reach");

  expect(
    await api.openSkillMd({
      path: "C:\\Users\\demo\\.anna\\skills\\agent-reach\\SKILL.md",
      skillName: "agent-reach",
    }),
  ).toBe(true);
  expect(await api.openSkillMd("C:\\Users\\demo\\.anna\\skills\\anatomy\\SKILL.md")).toBe(true);
  await api.openInIde("C:\\Users\\demo\\.anna\\skills\\agent-reach");
  await api.revealFolder("C:\\Users\\demo\\.anna\\skills\\agent-reach");

  // Input validation rejects blank required IDs/paths with ERR_INVALID
  await expect(api.inspect("   ")).rejects.toThrow(/skillId is required/);
  await expect(api.createGroup({ name: "  " })).rejects.toThrow(/group name is required/);
  await expect(api.openSkillMd("  ")).rejects.toThrow(/path is required/);

  // Bus event emission reaches skills-capable plugins
  const busPayloads: unknown[] = [];
  skillBroHost!.bus.subscribe(PLUGIN_BUS_TOPICS.skillsCatalogChanged, (m) => busPayloads.push(m.payload));
  runtime.emitSkillsCatalogChanged();
  expect(busPayloads).toHaveLength(1);

  // Verify openSkillMd forwarded explicit title & plain path cleanly
  const openCalls = calls.filter((c) => c.op === "openSkillMd");
  expect(openCalls).toEqual([
    {
      op: "openSkillMd",
      payload: {
        path: "C:\\Users\\demo\\.anna\\skills\\agent-reach\\SKILL.md",
        title: "agent-reach",
      },
    },
    {
      op: "openSkillMd",
      payload: {
        path: "C:\\Users\\demo\\.anna\\skills\\anatomy\\SKILL.md",
        title: undefined,
      },
    },
  ]);

  // Closing instance automatically unsubscribes catalog listener (zero leaks)
  const beforeCloseCount = receivedRevs.length;
  await runtime.close(liSkillBro.key);
  bridge.notifyCatalogChanged(makeSnap(99, []));
  expect(receivedRevs.length).toBe(beforeCloseCount);
});

test("SettingsPluginsTab single-line plain install hint resolves bilingual copy for registered/unregistered association and dropOver", () => {
  expect(resolvePluginInstallHintKey({ supported: true, registered: true }, false)).toBe("settings.pluginsDropHintAssoc");
  expect(resolvePluginInstallHintKey({ supported: true, registered: false }, false)).toBe("settings.pluginsDropHint");
  expect(resolvePluginInstallHintKey({ supported: false, registered: true }, false)).toBe("settings.pluginsDropHint");
  expect(resolvePluginInstallHintKey(null, false)).toBe("settings.pluginsDropHint");
  expect(resolvePluginInstallHintKey({ supported: true, registered: true }, true)).toBe("settings.pluginsDropActive");

  expect(t("zh", "settings.pluginsDropHintAssoc")).toBe("可将 .annaplugin 插件包拖入窗口，或在系统中直接双击安装。");
  expect(t("zh", "settings.pluginsDropHint")).toBe("可将 .annaplugin 插件包拖入窗口任意位置安装。");
  expect(t("en", "settings.pluginsDropHintAssoc")).toBe(
    "Drop a .annaplugin package anywhere in the window, or double-click it to install.",
  );
  expect(t("en", "settings.pluginsDropHint")).toBe("Drop a .annaplugin package anywhere in the window to install.");

  // Removed legacy two-column association i18n keys stay cleaned up across both dictionaries
  for (const deadKey of [
    "settings.pluginsAssocRegistered",
    "settings.pluginsAssocUnregistered",
    "settings.pluginsAssocEnsure",
    "settings.pluginsAssocDone",
  ]) {
    expect(deadKey in zh).toBe(false);
    expect(deadKey in en).toBe(false);
  }
});
