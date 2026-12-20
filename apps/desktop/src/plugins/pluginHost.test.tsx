import { expect, open, test } from "nsh/test";
import { RIGHT_PANE_VIEW_ORDER } from "../components/RightPane";
import {
  resolveTopBarPluginDockGeometry,
  TOPBAR_PLUGIN_DOCK_BORDER,
  TOPBAR_PLUGIN_DOCK_GAP,
  TOPBAR_PLUGIN_DOCK_ITEM_SIZE,
  TOPBAR_PLUGIN_DOCK_PAD,
} from "../components/TopBar";
import { getThemePalette } from "../theme/nord";
import { BUILTIN_PLUGINS } from "./builtin";

async function openApp() {
  return open("../../App.demo.tsx", { width: 1440, height: 900, platform: "windows" });
}

test("plugin view sits between audit and overview in the right-pane slide order (built-in scratchpad removed)", () => {
  const ids = RIGHT_PANE_VIEW_ORDER.map((t) => t.id);
  expect(ids).not.toContain("scratchpad");
  expect(ids.indexOf("audit")).toBeLessThan(ids.indexOf("plugin"));
  expect(ids.indexOf("plugin")).toBeLessThan(ids.indexOf("overview"));
});

test("ANNA ships with zero built-in plugins by default (plugins are installed via .annaplugin)", () => {
  expect(BUILTIN_PLUGINS).toEqual([]);
});

test("TopBar plugin dock geometry adapts to global cornerRadius with zero-gap flush inner highlights", () => {
  expect(TOPBAR_PLUGIN_DOCK_PAD).toBe(0);
  expect(TOPBAR_PLUGIN_DOCK_GAP).toBe(0);
  expect(TOPBAR_PLUGIN_DOCK_ITEM_SIZE).toBe(30);
  for (const radius of [0, 2, 4, 6, 8, 12, 16]) {
    const p = getThemePalette("light", "nord", "frost", radius);
    const g = resolveTopBarPluginDockGeometry(p);
    expect(g.outerRadius).toBe(p.radius.md);
    expect(g.outerRadius).not.toBe(999);
    expect(g.pad).toBe(0);
    expect(g.gap).toBe(0);
    expect(g.innerRadius).toBe(Math.max(0, g.outerRadius - 1));
    expect(g.itemSize).toBe(32 - g.borderWidth * 2);
  }
  // Sharp mode (0px) yields strictly sharp outer & inner corners
  expect(resolveTopBarPluginDockGeometry(getThemePalette("dark", "nord", "frost", 0))).toMatchObject({
    outerRadius: 0,
    innerRadius: 0,
    pad: 0,
    gap: 0,
  });
});

test("fresh startup shows zero TopBar plugin slots and Settings → 插件 shows empty state, single-line plain install hint & .annaplugin install button", async () => {
  const app = await openApp();

  // No built-in plugin slot in TopBar; zero stray divider lines and floating plugin dock hidden when empty
  expect(app.count("id:topbar-plugin-anna.mathlab")).toBe(0);
  expect(app.count("id:topbar-plugin-anna.sketchpad")).toBe(0);
  expect(app.layout("id:topbar-plugin-divider")).toBeNull();
  expect(app.layout("id:topbar-plugin-divider-end")).toBeNull();
  expect(app.layout("id:topbar-plugin-dock")).toBeNull();

  // Open Settings → 插件
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-plugins");
  await app.waitFor("id:settings-plugins-tab");

  // Empty state + install (.annaplugin) button + single-line plain install hint visible (rounded dropzone strip removed)
  expect(app.layout("id:settings-plugins-install")).not.toBeNull();
  expect(app.layout("id:settings-plugins-rescan")).not.toBeNull();
  expect(app.layout("id:settings-plugins-dropzone")).toBeNull();
  expect(app.layout("id:settings-plugins-assoc-btn")).toBeNull();
  expect(app.layout("id:settings-plugins-install-hint")).not.toBeNull();
  expect(app.layout("id:settings-plugins-empty")).not.toBeNull();

  // Demo bridge starts with Windows .annaplugin association registered -> bilingual single-sentence plain text
  await app.waitUntil(() =>
    app.texts().includes("可将 .annaplugin 插件包拖入窗口，或在系统中直接双击安装。"),
  );
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-lang-en");
  await app.press("id:settings-tab-plugins");
  await app.waitUntil(() =>
    app.texts().includes("Drop a .annaplugin package anywhere in the window, or double-click it to install."),
  );
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-lang-zh");
  await app.press("id:settings-tab-plugins");
  await app.waitUntil(() =>
    app.texts().includes("可将 .annaplugin 插件包拖入窗口，或在系统中直接双击安装。"),
  );

  // Other right-pane views remain unaffected
  await app.press("id:topbar-calendar-btn");
  await app.waitFor("id:right-calendar-pane");
});

test("default open mode UI sits below Theme, persists, resets to docked, and routes Settings/TopBar/Launcher open flows", async () => {
  const app = await open("./fixtures/pluginOpenMode.fixture.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
  });

  await app.waitFor("id:settings-plugins-tab");
  // Without Windows file association registered, single-line plain hint shows drag-only copy
  expect(app.layout("id:settings-plugins-dropzone")).toBeNull();
  expect(app.layout("id:settings-plugins-install-hint")).not.toBeNull();
  expect(app.texts()).toContain("可将 .annaplugin 插件包拖入窗口任意位置安装。");
  // Enabled plugins render inside the light-floating elevated dock with global radius.md outer corners,
  // zero interior padding/gap (full-height flush against 1px inner border walls), and concentric max(0, outer - 1) corners.
  const pluginDock = app.layout("id:topbar-plugin-dock");
  const mathlabBtn = app.layout("id:topbar-plugin-anna.mathlab");
  const minimalBtn = app.layout("id:topbar-plugin-test.minimal");
  expect(pluginDock).not.toBeNull();
  expect(mathlabBtn).not.toBeNull();
  expect(minimalBtn).not.toBeNull();
  if (pluginDock && mathlabBtn && minimalBtn) {
    const edgeInset = TOPBAR_PLUGIN_DOCK_BORDER;
    expect(TOPBAR_PLUGIN_DOCK_PAD).toBe(0);
    expect(TOPBAR_PLUGIN_DOCK_GAP).toBe(0);
    // Flush against 1px outer border on all 4 sides (0px interior gap)
    expect(Math.abs(mathlabBtn.y - (pluginDock.y + edgeInset))).toBeLessThanOrEqual(1);
    expect(Math.abs(pluginDock.y + pluginDock.height - (mathlabBtn.y + mathlabBtn.height) - edgeInset)).toBeLessThanOrEqual(1);
    expect(Math.abs(mathlabBtn.x - (pluginDock.x + edgeInset))).toBeLessThanOrEqual(1);
    expect(Math.abs(pluginDock.x + pluginDock.width - (minimalBtn.x + minimalBtn.width) - edgeInset)).toBeLessThanOrEqual(1);
    // Full-height 30x30 cells touching seamlessly with 0px gap
    expect(Math.abs(mathlabBtn.width - TOPBAR_PLUGIN_DOCK_ITEM_SIZE)).toBeLessThanOrEqual(1);
    expect(Math.abs(mathlabBtn.height - TOPBAR_PLUGIN_DOCK_ITEM_SIZE)).toBeLessThanOrEqual(1);
    expect(Math.abs(minimalBtn.x - (mathlabBtn.x + mathlabBtn.width))).toBeLessThanOrEqual(1);
  }
  expect(app.layout("id:topbar-plugin-divider")).toBeNull();
  expect(app.layout("id:topbar-plugin-divider-end")).toBeNull();

  // 1. Expand anna.mathlab card: header omits duplicate description, "配置项" heading is removed,
  //    internal "theme" setting is filtered out of host card, and "默认打开方式" uses SegmentedControl
  await app.press("id:settings-plugin-header-anna.mathlab");
  await app.waitFor("id:settings-plugin-anna.mathlab-openMode");

  expect(app.layout("id:settings-plugin-anna.mathlab-theme-follow")).toBeNull();
  expect(app.texts()).not.toContain("配置项");
  const openModeLayout = app.layout("id:settings-plugin-anna.mathlab-openMode");
  const openModeSegLayout = app.layout("id:settings-plugin-anna.mathlab-openMode-seg");
  const snapLayout = app.layout("id:settings-plugin-anna.mathlab-snap");
  expect(openModeLayout).not.toBeNull();
  expect(openModeSegLayout).not.toBeNull();
  expect(snapLayout).not.toBeNull();
  expect(snapLayout!.y).toBeGreaterThan(openModeLayout!.y);

  expect(app.accessibility("id:settings-plugin-anna.mathlab-openMode-docked")?.selected).toBe(true);
  expect(app.accessibility("id:settings-plugin-anna.mathlab-openMode-window")?.selected).toBe(false);

  // Minimal plugin (zero declared manifest settings) ALSO displays "默认打开方式" + Reset button
  await app.press("id:settings-plugin-header-test.minimal");
  await app.waitFor("id:settings-plugin-test.minimal-openMode");
  expect(app.layout("id:settings-plugin-reset-test.minimal")).not.toBeNull();
  expect(app.accessibility("id:settings-plugin-test.minimal-openMode-docked")?.selected).toBe(true);

  // 2. Switch anna.mathlab snap toggle & default open mode to 独立窗口 (window)
  await app.press("id:settings-plugin-anna.mathlab-snap");
  await app.press("id:settings-plugin-anna.mathlab-openMode-window");
  expect(app.accessibility("id:settings-plugin-anna.mathlab-snap")?.checked).toBe("false");
  expect(app.accessibility("id:settings-plugin-anna.mathlab-openMode-window")?.selected).toBe(true);
  expect(app.accessibility("id:settings-plugin-anna.mathlab-openMode-docked")?.selected).toBe(false);

  // 3. Clicking Settings "打开" opens directly in independent window without hijacking Settings right pane
  await app.press("id:settings-plugin-open-anna.mathlab");
  await app.waitUntil(() => app.accessibility("id:fixture-open-win-count")?.name === "1");
  expect(app.accessibility("id:fixture-win-log")?.name).toBe("open:anna.mathlab");
  expect(app.accessibility("id:fixture-right-view")?.name).toBe("settings:none");

  // 4. Clicking Settings "打开" again and clicking TopBar plugin icon both focus/reuse the existing window (no duplicates)
  await app.press("id:settings-plugin-open-anna.mathlab");
  await app.waitUntil(() => app.accessibility("id:fixture-win-log")?.name === "open:anna.mathlab,focus:anna.mathlab");
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("1");

  await app.press("id:topbar-plugin-anna.mathlab");
  await app.waitUntil(() => app.accessibility("id:fixture-win-log")?.name === "open:anna.mathlab,focus:anna.mathlab,focus:anna.mathlab");
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("1");
  expect(app.accessibility("id:fixture-right-view")?.name).toBe("settings:none");

  // 5. PluginLauncher item also routes to independent window (focuses existing window)
  await app.press("id:fixture-open-launcher");
  await app.waitFor("id:plugin-launcher-item-anna.mathlab");
  await app.press("id:plugin-launcher-item-anna.mathlab");
  await app.waitUntil(
    () =>
      app.accessibility("id:fixture-win-log")?.name ===
      "open:anna.mathlab,focus:anna.mathlab,focus:anna.mathlab,focus:anna.mathlab",
  );
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("1");

  // 6. Simulate closing the independent window, return to Settings, click "恢复默认" -> resets BOTH Theme and Default Open Mode
  await app.press("id:fixture-close-windows");
  await app.waitUntil(() => app.accessibility("id:fixture-open-win-count")?.name === "0");

  await app.press("id:topbar-settings-btn");
  await app.waitFor("id:settings-plugin-header-anna.mathlab");
  // R-4 RightPane keep-alive preserves expanded card state when returning to Settings; only expand if collapsed.
  if (app.layout("id:settings-plugin-reset-anna.mathlab") === null) {
    await app.press("id:settings-plugin-header-anna.mathlab");
  }
  await app.waitFor("id:settings-plugin-reset-anna.mathlab");
  // Persisted values survive switching away from Settings and back
  expect(app.accessibility("id:settings-plugin-anna.mathlab-snap")?.checked).toBe("false");
  expect(app.accessibility("id:settings-plugin-anna.mathlab-openMode-window")?.selected).toBe(true);

  await app.press("id:settings-plugin-reset-anna.mathlab");
  await app.waitUntil(() => app.accessibility("id:settings-plugin-anna.mathlab-openMode-docked")?.selected === true);
  expect(app.accessibility("id:settings-plugin-anna.mathlab-snap")?.checked).toBe("true");
  expect(app.accessibility("id:settings-plugin-anna.mathlab-openMode-window")?.selected).toBe(false);

  // 7. After reset to 侧栏打开, clicking Settings "打开" opens in right sidebar & manual header detach button works
  await app.press("id:settings-plugin-open-anna.mathlab");
  await app.waitFor("id:mock-mathlab-panel");
  expect(app.accessibility("id:fixture-right-view")?.name).toBe("plugin:anna.mathlab");
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("0");

  await app.waitFor("id:right-plugin-window-btn");
  await app.press("id:right-plugin-window-btn");
  await app.waitUntil(() => app.accessibility("id:fixture-open-win-count")?.name === "1");
  await app.waitFor("id:plugin-window-placeholder-anna.mathlab");

  // Dock back from placeholder restores sidebar panel
  await app.press("id:plugin-window-dock-btn");
  await app.waitFor("id:mock-mathlab-panel");
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("0");
});

test("Settings → 插件 uses detection-based update (shows 「更新完成」 / 「已是最新版本」, never opens file picker or auto-opens window)", async () => {
  const app = await open("./fixtures/pluginUpdate.fixture.tsx", {
    width: 1120,
    height: 820,
    platform: "windows",
  });

  await app.waitFor("id:settings-plugins-tab");
  await app.waitFor("id:settings-plugins-check-updates");
  // Mount auto-detects v1.1.0 at recorded sourcePath and marks card header with 「有新版本」 badge
  // AND lights up BOTH the TopBar settings gear dot AND the matching plugin dock icon dot (without enlarging slot)
  await app.waitFor("id:settings-plugin-update-badge-acme.hotmath");
  expect(app.texts().some((txt) => txt.includes("有新版本 v1.1.0"))).toBe(true);
  expect(app.accessibility("id:fixture-load-count")?.name).toBe("2");
  // C-145: Global Settings gear stays dot-free; plugin dock icon dot still lights up
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  const hotmathSlot = app.layout("id:topbar-plugin-acme.hotmath");
  const hotmathDot = app.layout("id:topbar-plugin-update-dot-acme.hotmath");
  expect(hotmathSlot).not.toBeNull();
  expect(hotmathDot).not.toBeNull();
  expect(app.layout("id:topbar-plugin-update-dot-acme.steady")).toBeNull();
  if (hotmathSlot && hotmathDot) {
    // Dot stays strictly inside the top-right quadrant of the 30x30 plugin dock item without growing it
    expect(hotmathSlot.height).toBeLessThanOrEqual(30);
    expect(hotmathDot.x).toBeGreaterThanOrEqual(hotmathSlot.x + hotmathSlot.width / 2);
    expect(hotmathDot.x + hotmathDot.width).toBeLessThanOrEqual(hotmathSlot.x + hotmathSlot.width);
    expect(hotmathDot.y).toBeGreaterThanOrEqual(hotmathSlot.y);
    expect(hotmathDot.y + hotmathDot.height).toBeLessThanOrEqual(hotmathSlot.y + hotmathSlot.height / 2);
  }

  // Expand card: action row shows 「打开 | 更新 | 恢复默认 | 卸载」 in order, with source path & custom setting preserved
  await app.press("id:settings-plugin-header-acme.hotmath");
  await app.waitFor("id:settings-plugin-update-acme.hotmath");
  expect(app.accessibility("id:settings-plugin-acme.hotmath-snap")?.checked).toBe("false");
  const openBox = app.layout("id:settings-plugin-open-acme.hotmath")!;
  const updateBox = app.layout("id:settings-plugin-update-acme.hotmath")!;
  const resetBox = app.layout("id:settings-plugin-reset-acme.hotmath")!;
  const uninstallBox = app.layout("id:settings-plugin-uninstall-acme.hotmath")!;
  expect(openBox).not.toBeNull();
  expect(updateBox).not.toBeNull();
  expect(resetBox).not.toBeNull();
  expect(uninstallBox).not.toBeNull();
  expect(openBox.x).toBeLessThan(updateBox.x);
  expect(updateBox.x).toBeLessThan(resetBox.x);
  expect(resetBox.x).toBeLessThan(uninstallBox.x);

  // 1. Click 「更新」 when update is detected -> updates in place, shows 「更新完成」, clears TopBar dots, never opens file picker or window
  await app.press("id:settings-plugin-update-acme.hotmath");
  await app.waitUntil(() => app.accessibility("id:fixture-load-count")?.name === "3");
  expect(app.accessibility("id:fixture-pick-count")?.name).toBe("0");
  expect(app.layout("id:settings-plugin-update-badge-acme.hotmath")).toBeNull();
  expect(app.layout("id:topbar-plugin-update-dot-acme.hotmath")).toBeNull();
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  await app.waitFor("id:settings-plugin-update-status-acme.hotmath");
  expect(app.texts().some((txt) => txt.includes("v1.1.0"))).toBe(true);
  expect(app.texts().some((txt) => txt.includes("更新完成"))).toBe(true);
  // User setting stays intact after hot-update
  expect(app.accessibility("id:settings-plugin-acme.hotmath-snap")?.checked).toBe("false");

  // 2. Click 「更新」 again when already up to date -> reports 「已是最新版本」 directly, NEVER opens file picker
  await app.press("id:settings-plugin-update-acme.hotmath");
  await app.waitUntil(() => app.texts().some((txt) => txt.includes("已是最新版本")));
  expect(app.accessibility("id:fixture-pick-count")?.name).toBe("0");
  expect(app.accessibility("id:fixture-load-count")?.name).toBe("3");

  // 3. Simulate rebuilding local .annaplugin with SAME version (different SHA-256) -> clicking 「更新」 directly detects & updates
  await app.press("id:fixture-rebuild-same-ver");
  await app.press("id:settings-plugin-update-acme.hotmath");
  await app.waitUntil(() => app.accessibility("id:fixture-load-count")?.name === "4");
  expect(app.accessibility("id:fixture-pick-count")?.name).toBe("0");
  expect(app.layout("id:settings-plugin-update-badge-acme.hotmath")).toBeNull();
  expect(app.texts().some((txt) => txt.includes("更新完成"))).toBe(true);
  expect(app.accessibility("id:settings-plugin-acme.hotmath-snap")?.checked).toBe("false");
});

test("Standalone plugin window renders unified 44px custom titlebar (left logo+name, center slot + drag spacer, right TopBar controls) and stays legacy-compatible", async () => {
  const app = await open("./fixtures/pluginWindowTitlebar.fixture.tsx", {
    width: 1000,
    height: 700,
    platform: "windows",
  });

  // 1. Slotted plugin: fixed 44px custom titlebar with hidden OS titleBar option
  await app.waitFor("id:plugin-window-titlebar-acme.slotted");
  const titlebar = app.layout("id:plugin-window-titlebar-acme.slotted")!;
  expect(titlebar.height).toBe(44);
  expect(app.accessibility("id:fixture-win-telemetry")?.name).toContain("opt=hidden:44");

  // Left: logo + plugin name; Center: declarative TitleBarSlot + draggable spacer; Right: 3x 46px controls
  const left = app.layout("id:plugin-window-titlebar-left-acme.slotted")!;
  const slotContent = app.layout("id:fixture-declarative-slot")!;
  const dragSpacer = app.layout("id:plugin-window-titlebar-drag-spacer-acme.slotted")!;
  const minBtn = app.layout("id:plugin-window-btn-minimize-acme.slotted")!;
  const maxBtn = app.layout("id:plugin-window-btn-maximize-acme.slotted")!;
  const closeBtn = app.layout("id:plugin-window-btn-close-acme.slotted")!;

  expect(left.x).toBeLessThan(slotContent.x);
  expect(slotContent.x).toBeLessThan(dragSpacer.x);
  expect(dragSpacer.width).toBeGreaterThanOrEqual(24);
  expect(minBtn.width).toBe(46);
  expect(maxBtn.width).toBe(46);
  expect(closeBtn.width).toBe(46);
  expect(minBtn.x).toBeLessThan(maxBtn.x);
  expect(maxBtn.x).toBeLessThan(closeBtn.x);
  expect(app.texts()).toContain("插槽工作室");
  expect(app.texts()).toContain("tab:canvas h:44");

  // Interactive button inside center slot works cleanly
  await app.press("id:fixture-slot-tab-notes");
  expect(app.texts()).toContain("tab:notes h:44");

  // Imperative host.window.setTitleBarSlot overrides declarative slot and cleans up on unsubscribe
  await app.press("id:fixture-set-imperative-slot");
  await app.waitFor("id:fixture-imperative-slot");
  expect(app.layout("id:fixture-declarative-slot")).toBeNull();
  await app.press("id:fixture-clear-imperative-slot");
  await app.waitFor("id:fixture-declarative-slot");

  // Right caption controls invoke minimize / maximize-restore / close cleanly
  await app.press("id:plugin-window-btn-minimize-acme.slotted");
  await app.press("id:plugin-window-btn-maximize-acme.slotted");
  expect(app.accessibility("id:fixture-win-telemetry")?.name).toContain("min=1,max=1,close=0");
  await app.press("id:plugin-window-btn-maximize-acme.slotted");
  await app.press("id:plugin-window-btn-close-acme.slotted");
  expect(app.accessibility("id:fixture-win-telemetry")?.name).toContain("min=1,max=0,close=1");

  // 2. Legacy plugin without TitleBarSlot renders clean 44px bar with no slot content & full drag spacer
  await app.press("id:fixture-switch-legacy");
  await app.waitFor("id:plugin-window-titlebar-acme.legacy");
  expect(app.layout("id:plugin-window-titlebar-acme.legacy")!.height).toBe(44);
  expect(app.layout("id:plugin-window-titlebar-slot-content-acme.legacy")).toBeNull();
  expect(app.layout("id:plugin-window-titlebar-drag-spacer-acme.legacy")!.width).toBeGreaterThan(200);
  expect(app.texts()).toContain("旧版画板");
});

test("Settings → 插件 shortcut recorder supports manifest.defaultShortcut, conflict check, custom recording, clear, and global window open/focus", async () => {
  const app = await open("./fixtures/pluginOpenMode.fixture.tsx", {
    width: 1120,
    height: 820,
    platform: "windows",
  });

  await app.waitFor("id:settings-plugins-tab");
  await app.waitFor("id:settings-plugin-shortcut-anna.mathlab");
  await app.waitFor("id:settings-plugin-shortcut-test.minimal");

  // 1. manifest.defaultShortcut ("Ctrl+Shift+M") is immediately visible on collapsed card with clear button
  expect(app.accessibility("id:settings-plugin-shortcut-anna.mathlab")?.name).toBe("Ctrl+Shift+M");
  expect(app.layout("id:settings-plugin-shortcut-clear-anna.mathlab")).not.toBeNull();
  expect(app.accessibility("id:settings-plugin-shortcut-test.minimal")?.name).toBe("设置快捷键");
  expect(app.layout("id:settings-plugin-shortcut-clear-test.minimal")).toBeNull();

  // 2. Pressing Ctrl+Shift+M from Settings immediately opens MathField standalone window;
  //    pressing again focuses the already-open window without opening a duplicate
  await app.keyboard.press("ctrl+shift+m");
  await app.waitUntil(() => app.accessibility("id:fixture-win-log")?.name === "open:anna.mathlab");
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("1");

  await app.keyboard.press("ctrl+shift+m");
  await app.waitUntil(
    () => app.accessibility("id:fixture-win-log")?.name === "open:anna.mathlab,focus:anna.mathlab",
  );
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("1");

  // 3. Recording a conflicting shortcut on test.minimal reports inline conflict WITHOUT launching MathField
  await app.press("id:settings-plugin-shortcut-test.minimal");
  expect(app.accessibility("id:settings-plugin-shortcut-test.minimal")?.name).toBe("按下组合键…");
  await app.keyboard.press("ctrl+shift+m");
  await app.waitFor("id:settings-plugin-shortcut-error-test.minimal");
  expect(app.texts().join("\n")).toContain("快捷键 Ctrl+Shift+M 已被「ANNA MathField」占用");
  expect(app.accessibility("id:fixture-win-log")?.name).toBe("open:anna.mathlab,focus:anna.mathlab");

  // 4. Recording a non-conflicting shortcut (Alt+Shift+G) persists, updates label, clears error, and triggers window open
  await app.press("id:settings-plugin-shortcut-test.minimal");
  await app.keyboard.press("alt+shift+g");
  await app.waitUntil(() => app.accessibility("id:settings-plugin-shortcut-test.minimal")?.name === "Alt+Shift+G");
  expect(app.layout("id:settings-plugin-shortcut-error-test.minimal")).toBeNull();
  expect(app.layout("id:settings-plugin-shortcut-clear-test.minimal")).not.toBeNull();

  await app.keyboard.press("alt+shift+g");
  await app.waitUntil(() =>
    (app.accessibility("id:fixture-win-log")?.name ?? "").endsWith(",open:test.minimal"),
  );
  expect(app.accessibility("id:fixture-open-win-count")?.name).toBe("2");

  // 5. Clicking clear (×) removes MathField's defaultShortcut cleanly and unbinds it
  const logBeforeClear = app.accessibility("id:fixture-win-log")?.name ?? "";
  await app.press("id:settings-plugin-shortcut-clear-anna.mathlab");
  await app.waitUntil(() => app.accessibility("id:settings-plugin-shortcut-anna.mathlab")?.name === "设置快捷键");
  expect(app.layout("id:settings-plugin-shortcut-clear-anna.mathlab")).toBeNull();

  await app.keyboard.press("ctrl+shift+m");
  await app.wait(60);
  expect(app.accessibility("id:fixture-win-log")?.name).toBe(logBeforeClear);
});
