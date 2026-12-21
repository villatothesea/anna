import { expect, open, test } from "nsh/test";
import { getThemePalette, hexToRgba } from "../theme/nord";
import {
  resolveCargoHomeDefaultDisplay,
  resolveCargoHomeSaveValue,
} from "./SettingsCargoToolCard";
import { resolveFastshPresetCardStyles } from "./SettingsFastshCard";

const RPC_HOST = {
  handlers: {
    "anna.rpc": () => ({ ok: true }),
  },
};

test("Settings -> FastSH card supports one-click install, enable toggle, Doctor, and safe uninstall on Windows", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");

  // Default tab is providers; FastSH card should NOT render inside providers
  expect(app.layout("id:settings-fastsh-card")).toBeNull();
  expect(app.layout("id:settings-tab-fastsh")).not.toBeNull();
  expect(app.texts()).toContain("工具");

  // Switch to dedicated FastSH tab (cards are collapsed by default like Settings -> Plugins)
  await app.press("id:settings-tab-fastsh");
  expect(app.layout("id:settings-fastsh-card")).not.toBeNull();
  expect(app.layout("id:fastsh-card-body")).toBeNull();
  expect(app.layout("id:fastsh-install-btn")).toBeNull();
  expect(app.texts()).toContain("未安装");

  // Expand FastSH card via header/chevron
  await app.press("id:fastsh-card-header");
  expect(app.layout("id:fastsh-card-body")).not.toBeNull();
  expect(app.layout("id:fastsh-install-btn")).not.toBeNull();
  expect(app.layout("id:fastsh-windows-only-banner")).toBeNull();

  // 1. One-click install (autoEnable: true)
  await app.press("id:fastsh-install-btn");
  expect(app.layout("id:fastsh-install-btn")).toBeNull();
  expect(app.layout("id:fastsh-installed-btn")).not.toBeNull();
  expect(app.accessibility("id:fastsh-installed-btn")?.disabled).toBe(true);
  expect(app.layout("id:fastsh-check-update-btn")).not.toBeNull();
  expect(app.layout("id:fastsh-doctor-btn")).not.toBeNull();
  expect(app.layout("id:fastsh-uninstall-btn")).not.toBeNull();
  expect(app.texts()).toContain("已安装");
  expect(app.accessibility("id:fastsh-enable-toggle-on")?.selected).toBe(true);
  expect(app.texts()).toContain("v0.4.2");
  expect(app.texts()).toContain("ANNA 托管");
  expect(app.layout("id:fastsh-meta-path")).not.toBeNull();

  // Pressing the disabled "已安装" button is rejected by nsh as disabled and must NOT trigger fastsh.install
  const installCountBefore = app.host
    .posts()
    .filter(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "fastsh.install",
    ).length;
  expect(installCountBefore).toBe(1);
  let disabledPressBlocked = false;
  try {
    await app.press("id:fastsh-installed-btn");
  } catch (err) {
    disabledPressBlocked = String(err).includes("disabled");
  }
  expect(disabledPressBlocked).toBe(true);
  const installCountAfterDisabledPress = app.host
    .posts()
    .filter(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "fastsh.install",
    ).length;
  expect(installCountAfterDisabledPress).toBe(1);

  // Verify RPC payload sent
  const installRpc = app.host
    .posts()
    .find(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "fastsh.install",
    );
  expect(installRpc).toBeDefined();
  expect((installRpc?.data as { params?: { autoEnable?: boolean } })?.params?.autoEnable).toBe(true);

  // 2. Run Doctor
  await app.press("id:fastsh-doctor-btn");
  expect(app.layout("id:fastsh-doctor-result")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("自检通过");
  expect(app.texts().join("\n")).toContain("mcp: stdio ready");

  // 3. Toggle disabled -> enabled
  await app.press("id:fastsh-enable-toggle-off");
  expect(app.accessibility("id:fastsh-enable-toggle-off")?.selected).toBe(true);
  await app.press("id:fastsh-enable-toggle-on");
  expect(app.accessibility("id:fastsh-enable-toggle-on")?.selected).toBe(true);

  // 4. Uninstall (managed install) -> restores uninstalled state and clickable One-Click Install for reinstall
  await app.press("id:fastsh-uninstall-btn");
  expect(app.layout("id:fastsh-install-btn")).not.toBeNull();
  expect(app.layout("id:fastsh-installed-btn")).toBeNull();
  expect(app.layout("id:fastsh-uninstall-btn")).toBeNull();
  expect(app.texts()).toContain("未安装");
  const uninstallRpc = app.host
    .posts()
    .find(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "fastsh.uninstall",
    );
  expect(uninstallRpc).toBeDefined();

  // 5. Reinstall after uninstall works seamlessly
  await app.press("id:fastsh-install-btn");
  expect(app.layout("id:fastsh-install-btn")).toBeNull();
  expect(app.layout("id:fastsh-installed-btn")).not.toBeNull();
  expect(app.accessibility("id:fastsh-installed-btn")?.disabled).toBe(true);
});

test("Settings -> FastSH card hides uninstall for external PATH installs", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-fastsh");
  await app.press("id:fastsh-card-expand");

  await app.host.send("anna.fastshStatus", {
    supported: true,
    installed: true,
    enabled: true,
    source: "path",
    binaryPath: "C:\\Tools\\fastsh.exe",
    version: "0.4.1",
  });

  expect(app.layout("id:fastsh-doctor-btn")).not.toBeNull();
  expect(app.layout("id:fastsh-uninstall-btn")).toBeNull();
  expect(app.layout("id:fastsh-uninstall-external-hint")).not.toBeNull();
  expect(app.texts()).toContain("系统 PATH");
});

test("Settings -> FastSH card switches presets, edits advanced options to custom, and resets defaults", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-fastsh");
  await app.press("id:fastsh-card-header");

  // Initially standard preset, no custom badge
  expect(app.layout("id:fastsh-preset-standard")).not.toBeNull();
  expect(app.layout("id:fastsh-preset-large-output")).not.toBeNull();
  expect(app.layout("id:fastsh-preset-unlimited")).not.toBeNull();
  expect(app.layout("id:fastsh-preset-custom-badge")).toBeNull();

  // Switch to large-output & unlimited presets
  await app.press("id:fastsh-preset-large-output");
  expect(app.layout("id:fastsh-preset-custom-badge")).toBeNull();

  await app.press("id:fastsh-preset-unlimited");
  expect(app.layout("id:fastsh-preset-custom-badge")).toBeNull();

  // Expand Advanced Runtime Options
  await app.press("id:fastsh-advanced-toggle");
  expect(app.layout("id:fastsh-advanced-panel")).not.toBeNull();

  // Toggle disableCache -> automatically enters custom preset state
  await app.press("id:fastsh-adv-disable-cache-toggle-on");
  expect(app.layout("id:fastsh-preset-custom-badge")).not.toBeNull();

  // Fill noBuiltin, fallbackEncoding, extraArgs & apply
  await app.type("id:fastsh-adv-no-builtin-input", "awk,jq");
  await app.type("id:fastsh-adv-fallback-encoding-input", "cp936");
  await app.type("id:fastsh-adv-extra-args-input", "--verbose");
  await app.press("id:fastsh-adv-apply-btn");
  expect(app.layout("id:fastsh-preset-custom-badge")).not.toBeNull();
  expect(app.value("id:fastsh-adv-no-builtin-input")).toBe("awk,jq");
  expect(app.value("id:fastsh-adv-fallback-encoding-input")).toBe("cp936");
  expect(app.value("id:fastsh-adv-extra-args-input")).toBe("--verbose");

  // Reset defaults -> returns to standard preset and removes custom badge
  await app.press("id:fastsh-reset-defaults-btn");
  expect(app.layout("id:fastsh-preset-custom-badge")).toBeNull();
  expect(app.value("id:fastsh-adv-max-output-input")).toBe("8800");
  expect(app.value("id:fastsh-adv-no-builtin-input")).toBe("");
});

test("Settings -> FastSH card displays pending running workers notice and reloads idle workers", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-fastsh");
  await app.press("id:fastsh-card-header");

  // Simulate 2 running Workers pending seamless switch
  await app.host.send("anna.fastshStatus", {
    supported: true,
    installed: true,
    enabled: true,
    source: "managed",
    binaryPath: "C:\\Users\\demo\\.anna\\bin\\fastsh.exe",
    version: "0.4.2",
    pendingRunningWorkers: 2,
  });

  expect(app.layout("id:fastsh-pending-workers-banner")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("有 2 个运行中 Worker 将在当前轮结束后自动切换新配置");

  // Trigger immediate reload of idle Workers
  await app.press("id:fastsh-reload-idle-btn");
  expect(app.layout("id:fastsh-reload-result")).not.toBeNull();
  const reloadRpc = app.host
    .posts()
    .find(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "fastsh.reloadIdleWorkers",
    );
  expect(reloadRpc).toBeDefined();
});

test("Settings -> FastSH card shows Windows-only notice and disables controls on non-Windows platforms", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "macos",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-fastsh");
  await app.press("id:fastsh-card-header");

  // Ensure unsupported status is shown (either detected via platform or daemon status)
  await app.host.send("anna.fastshStatus", { supported: false });

  expect(app.layout("id:settings-fastsh-card")).not.toBeNull();
  expect(app.layout("id:fastsh-windows-only-banner")).not.toBeNull();
  expect(app.texts()).toContain("仅 Windows 支持");
  expect(app.layout("id:fastsh-install-btn")).toBeNull();
  expect(app.layout("id:fastsh-preset-standard")).toBeNull();
});

test("Settings -> FastSH tab shows 'FastSH' in both zh/en and fits inside strip without clipping", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1120,
    height: 760,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");

  const assertAllTabsFit = () => {
    const strip = app.layout("id:settings-tabs-strip");
    expect(strip).not.toBeNull();
    if (!strip) return;
    let prevRight = strip.x;
    for (const id of ["providers", "guardrails", "remote", "fastsh"]) {
      const tab = app.layout(`id:settings-tab-${id}`);
      expect(tab).not.toBeNull();
      if (tab) {
        expect(tab.clipped).toBe(false);
        expect(tab.x).toBeGreaterThanOrEqual(prevRight - 1);
        expect(tab.x + tab.width).toBeLessThanOrEqual(strip.x + strip.width + 1);
        prevRight = tab.x + tab.width;
      }
    }
  };

  // zh locale
  expect(app.texts()).toContain("工具");
  assertAllTabsFit();

  // Switch to en locale
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-lang-en");
  expect(app.texts()).toContain("Tools");
  assertAllTabsFit();

  // Switch to Tools tab in en locale
  await app.press("id:settings-tab-fastsh");
  expect(app.layout("id:settings-fastsh-card")).not.toBeNull();
  expect(app.layout("id:settings-cargo-tool-card")).not.toBeNull();
  expect(app.texts()).toContain("FastSH Terminal Acceleration");
  expect(app.texts()).toContain("huacnlee/cargo (Rust Shared Build Cache)");
});

test("Settings -> FastSH live status banner shows install progress, fallback message, light polling, and active/pending states", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-fastsh");
  await app.press("id:fastsh-card-header");

  // 1. Installing without installProgress (older backend fallback)
  await app.host.send("anna.fastshStatus", {
    supported: true,
    installed: false,
    enabled: false,
    installing: true,
    installProgress: null,
  });

  expect(app.layout("id:fastsh-installing-banner")).not.toBeNull();
  expect(app.layout("id:fastsh-active-status-banner")).toBeNull();
  expect(app.texts()).toContain("安装中");
  expect(app.texts()).toContain("正在从 GitHub 下载并校验 FastSH…");
  expect(app.layout("id:fastsh-install-progress-bar")).toBeNull();

  // 2. Installing with live installProgress (message + downloadedBytes/totalBytes) + polling check
  const getStatusBefore = app.host
    .posts()
    .filter(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "fastsh.getStatus",
    ).length;

  await app.host.send("anna.fastshStatus", {
    supported: true,
    installed: false,
    enabled: false,
    installing: true,
    installProgress: {
      phase: "downloading",
      message: "正在下载 fastsh-windows-x86_64.exe…",
      downloadedBytes: 1_572_864,
      totalBytes: 3_145_728,
    },
  });

  expect(app.texts()).toContain("正在下载 fastsh-windows-x86_64.exe…");
  expect(app.texts()).toContain("1.5 MB / 3.0 MB (50%)");
  expect(app.layout("id:fastsh-install-progress-bar")).not.toBeNull();

  await app.wait(1150);
  const getStatusAfter = app.host
    .posts()
    .filter(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "fastsh.getStatus",
    ).length;
  expect(getStatusAfter).toBeGreaterThan(getStatusBefore);

  // 3. Installed & enabled (effective, no pending workers) — also verifies compatibility without installing/installProgress
  await app.host.send("anna.fastshStatus", {
    supported: true,
    installed: true,
    enabled: true,
    installing: false,
    installProgress: undefined,
    source: "managed",
    binaryPath: "C:\\Users\\demo\\.anna\\bin\\fastsh.exe",
    version: "0.4.2",
    pendingRunningWorkers: 0,
  });

  expect(app.layout("id:fastsh-installing-banner")).toBeNull();
  expect(app.layout("id:fastsh-active-status-banner")).not.toBeNull();
  // Active status banner uses neutral fine border matching metadata strip below (no green fill/border)
  const fastshBannerStyle = app.viewStyle("id:fastsh-active-status-banner");
  const fastshMetaStyle = app.viewStyle("id:fastsh-meta-strip");
  expect(fastshBannerStyle?.backgroundColor).toBe(fastshMetaStyle?.backgroundColor);
  expect(fastshBannerStyle?.borderColors?.[0]).toBe(fastshMetaStyle?.borderColors?.[0]);
  expect(app.texts()).toContain("已启用 · 新建/空闲 Worker 将自动挂载");
  expect(app.texts()).toContain("当前配置已生效");

  // 4. Installed & enabled with pending running workers -> shows pending hot-reload state
  await app.host.send("anna.fastshStatus", {
    supported: true,
    installed: true,
    enabled: true,
    pendingRunningWorkers: 3,
  });

  expect(app.layout("id:fastsh-active-status-banner")).not.toBeNull();
  expect(app.texts()).toContain("待热重载（3 个运行中 Worker 轮末切换）");
});

test("Settings -> FastSH card displays C-059 official update banner, triggers fastsh.update, and supports forceRefresh check", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-fastsh");
  await app.press("id:fastsh-card-header");

  // Inject C-059 status with an official update available (v1.0.0 -> v1.5.0)
  await app.host.send("anna.fastshStatus", {
    supported: true,
    installed: true,
    enabled: true,
    source: "managed",
    binaryPath: "C:\\Users\\demo\\.anna\\bin\\fastsh.exe",
    version: "1.0.0",
    latestVersion: "1.5.0",
    updateAvailable: true,
    updateLabel: "v1.0.0 → v1.5.0",
    checkedAt: 1797500000000,
    checkError: null,
  });

  // Update banner + version label + disabled installed button are all visible
  expect(app.layout("id:fastsh-update-banner")).not.toBeNull();
  expect(app.layout("id:fastsh-update-label")).not.toBeNull();
  expect(app.layout("id:fastsh-update-btn")).not.toBeNull();
  expect(app.layout("id:fastsh-install-btn")).toBeNull();
  expect(app.layout("id:fastsh-installed-btn")).not.toBeNull();
  expect(app.accessibility("id:fastsh-installed-btn")?.disabled).toBe(true);
  expect(app.texts().join("\n")).toContain("v1.0.0 → v1.5.0");

  // Click Update -> calls fastsh.update, upgrades to v1.5.0, hides update banner, shows notice
  await app.press("id:fastsh-update-btn");
  const updateRpc = app.host
    .posts()
    .find(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "fastsh.update",
    );
  expect(updateRpc).toBeDefined();
  expect(app.layout("id:fastsh-update-banner")).toBeNull();
  expect(app.texts()).toContain("v1.5.0");
  expect(app.texts().join("\n")).toContain("已更新至 v1.5.0");
  expect(app.layout("id:fastsh-installed-btn")).not.toBeNull();
  expect(app.accessibility("id:fastsh-installed-btn")?.disabled).toBe(true);

  // Manual Check Updates -> calls fastsh.getStatus with { forceRefresh: true } and reports up-to-date
  await app.press("id:fastsh-check-update-btn");
  const forceRefreshRpc = app.host
    .posts()
    .find(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "fastsh.getStatus" &&
        (p.data as { params?: { forceRefresh?: boolean } })?.params?.forceRefresh === true,
    );
  expect(forceRefreshRpc).toBeDefined();
  expect(app.layout("id:fastsh-check-notice")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("当前已是最新版本 (v1.5.0)");

  // Non-fatal checkError from backend displays gracefully without hiding installed controls
  await app.host.send("anna.fastshStatus", {
    checkError: "GitHub API rate limited",
  });
  await app.press("id:fastsh-check-update-btn");
  expect(app.texts().join("\n")).toContain("检查更新失败：GitHub API rate limited");
});

test("C-145: Tools toolbox renders FastSH + huacnlee/cargo cards, global Settings entry has zero update dot, and update dots appear strictly on the 4 target tabs", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-fastsh");

  // 1. Both FastSH and huacnlee/cargo cards render collapsed by default, expanding reveals GitHub links & controls
  expect(app.layout("id:settings-tools-tab")).not.toBeNull();
  expect(app.layout("id:settings-fastsh-card")).not.toBeNull();
  expect(app.layout("id:settings-cargo-tool-card")).not.toBeNull();
  expect(app.layout("id:fastsh-card-body")).toBeNull();
  expect(app.layout("id:cargo-tool-card-body")).toBeNull();
  await app.press("id:fastsh-card-header");
  await app.press("id:cargo-tool-card-header");
  expect(app.layout("id:fastsh-repo-link-btn")).not.toBeNull();
  expect(app.layout("id:cargo-tool-repo-link-btn")).not.toBeNull();

  await app.press("id:fastsh-repo-link-btn");
  await app.press("id:cargo-tool-repo-link-btn");
  expect(app.openedUrls()).toContain("https://github.com/QwinkleTee/fastsh");
  expect(app.openedUrls()).toContain("https://github.com/huacnlee/cargo");

  // 2. huacnlee/cargo install -> toggle enable -> custom cargoHomeDir -> update -> uninstall lifecycle
  expect(app.layout("id:cargo-tool-install-btn")).not.toBeNull();
  await app.press("id:cargo-tool-install-btn");
  expect(app.layout("id:cargo-tool-installed-btn")).not.toBeNull();
  expect(app.accessibility("id:cargo-tool-enable-toggle-off")?.selected).toBe(true);
  await app.press("id:cargo-tool-enable-toggle-on");
  expect(app.accessibility("id:cargo-tool-enable-toggle-on")?.selected).toBe(true);
  expect(app.layout("id:cargo-tool-active-banner")).not.toBeNull();
  // Active status banner uses neutral fine border matching metadata strip below (no green fill/border)
  const cargoBannerStyle = app.viewStyle("id:cargo-tool-active-banner");
  const cargoMetaStyle = app.viewStyle("id:cargo-tool-meta-strip");
  expect(cargoBannerStyle?.backgroundColor).toBe(cargoMetaStyle?.backgroundColor);
  expect(cargoBannerStyle?.borderColors?.[0]).toBe(cargoMetaStyle?.borderColors?.[0]);

  // 2b. Optional custom CARGO_HOME directory: pre-fills effective dir, manual input + save + inline browser + reset back to default
  expect(app.layout("id:cargo-tool-home-section")).not.toBeNull();
  expect(app.layout("id:cargo-tool-home-input")).not.toBeNull();
  expect(app.layout("id:cargo-tool-effective-targets-row")).toBeNull();
  expect(app.value("id:cargo-tool-home-input")).toBe("C:\\Users\\demo\\.cargo\\targets");
  expect(app.layout("id:cargo-tool-home-clear-btn")).toBeNull();
  await app.clear("id:cargo-tool-home-input");
  await app.type("id:cargo-tool-home-input", "E:\\CargoCache");
  await app.press("id:cargo-tool-home-save-btn");
  expect(app.value("id:cargo-tool-home-input")).toBe("E:\\CargoCache");
  expect(app.layout("id:cargo-tool-home-clear-btn")).not.toBeNull();
  const setCargoHomeRpc = app.host
    .posts()
    .find(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "tools.cargo.setConfig" &&
        (p.data as { params?: { cargoHomeDir?: string | null } })?.params?.cargoHomeDir === "E:\\CargoCache",
    );
  expect(setCargoHomeRpc).toBeDefined();

  // Open inline folder picker and toggle closed cleanly
  await app.press("id:cargo-tool-home-pick-btn");
  expect(app.layout("id:cargo-tool-home-browser")).not.toBeNull();
  await app.press("id:cargo-tool-home-pick-btn");
  expect(app.layout("id:cargo-tool-home-browser")).toBeNull();

  // Clear custom cargoHomeDir back to default effective directory
  await app.press("id:cargo-tool-home-clear-btn");
  expect(app.value("id:cargo-tool-home-input")).toBe("C:\\Users\\demo\\.cargo\\targets");
  expect(app.layout("id:cargo-tool-home-clear-btn")).toBeNull();

  // 3. Initially zero update dots on any tab or global Settings button
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  for (const tabId of ["providers", "orchestration", "guardrails", "mcp", "remote", "fastsh", "plugins", "about"]) {
    expect(app.layout(`id:settings-tab-update-dot-${tabId}`)).toBeNull();
  }

  // 4. huacnlee/cargo update lights up ONLY the Tools tab dot (never global Settings gear)
  await app.host.send("anna.cargoToolStatus", {
    installed: true,
    version: "0.103.0-2",
    latestVersion: "0.103.0-3",
    updateAvailable: true,
    updateLabel: "v0.103.0-2 → v0.103.0-3",
  });
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-fastsh")).not.toBeNull();
  expect(app.layout("id:cargo-tool-update-banner")).not.toBeNull();
  expect(app.texts()).toContain("v0.103.0-2 → v0.103.0-3");

  // One-click upgrade clears the Tools tab dot
  await app.press("id:cargo-tool-update-btn");
  expect(app.layout("id:cargo-tool-update-banner")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-fastsh")).toBeNull();

  // FastSH update ALSO lights up the Tools tab dot
  await app.host.send("anna.fastshStatus", {
    supported: true,
    installed: true,
    version: "1.0.0",
    latestVersion: "1.2.0",
    updateAvailable: true,
    updateLabel: "v1.0.0 → v1.2.0",
  });
  expect(app.layout("id:settings-tab-update-dot-fastsh")).not.toBeNull();

  // 5. CLI update lights up Providers tab dot; ANNA app update lights up About tab dot;
  //    global Settings button NEVER shows a dot, and the other 4 tabs NEVER show a dot!
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: now,
    type: "cli.updatesChanged",
    payload: {
      updates: [
        {
          cli: "claude",
          installedVersion: "1.0.10",
          latestVersion: "1.0.25",
          updateAvailable: true,
          updateCommand: "npm i -g @anthropic-ai/claude-code@latest",
          status: "idle",
          checkedAt: now,
          error: null,
        },
      ],
    },
  });
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: now + 1,
    type: "system.updateAvailable",
    payload: {
      supported: true,
      available: true,
      updating: false,
      currentCommit: "11111111",
      latestCommit: "22222222",
      latestSubject: "feat: new desktop release",
      sourceRepoPath: null,
      installDir: null,
    },
  });

  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-fastsh")).not.toBeNull();
  expect(app.layout("id:settings-tab-update-dot-providers")).not.toBeNull();
  expect(app.layout("id:settings-tab-update-dot-about")).not.toBeNull();
  for (const nonUpdateTab of ["orchestration", "guardrails", "mcp", "remote"]) {
    expect(app.layout(`id:settings-tab-update-dot-${nonUpdateTab}`)).toBeNull();
  }

  // Uninstall huacnlee/cargo resets card back to install button cleanly
  await app.press("id:cargo-tool-uninstall-btn");
  expect(app.layout("id:cargo-tool-install-btn")).not.toBeNull();
  expect(app.layout("id:cargo-tool-active-banner")).toBeNull();
});

test("C-163: FastSH preset uses structural primary fill in light & accent fill in dark; Cargo input shows resolved/effective dir directly without sub-caption", async () => {
  const autoStatus = {
    cargoHomeDir: null,
    effectiveTargetsDir: "C:\\Users\\dev\\.cargo\\targets",
    resolvedTargetsDir: "C:\\workspace\\SharedCargo\\huacnlee-targets",
  };
  expect(resolveCargoHomeDefaultDisplay(autoStatus)).toBe(
    "C:\\workspace\\SharedCargo\\huacnlee-targets",
  );
  expect(
    resolveCargoHomeDefaultDisplay({
      cargoHomeDir: null,
      effectiveTargetsDir: "C:\\Users\\dev\\.cargo\\targets",
      resolvedTargetsDir: null,
    }),
  ).toBe("C:\\Users\\dev\\.cargo\\targets");
  expect(
    resolveCargoHomeDefaultDisplay({
      cargoHomeDir: "E:\\CargoCache",
      effectiveTargetsDir: "E:\\CargoCache\\targets",
      resolvedTargetsDir: "e:\\cargocache\\targets",
    }),
  ).toBe("E:\\CargoCache");

  // Save logic: unchanged/equal to auto-resolved default stays null; custom path persists
  expect(
    resolveCargoHomeSaveValue("C:\\workspace\\SharedCargo\\huacnlee-targets", autoStatus),
  ).toBeNull();
  expect(resolveCargoHomeSaveValue("C:\\Users\\dev\\.cargo\\targets", autoStatus)).toBeNull();
  expect(resolveCargoHomeSaveValue("D:\\MyCargo", autoStatus)).toBe("D:\\MyCargo");
  expect(resolveCargoHomeSaveValue("", { ...autoStatus, cargoHomeDir: "D:\\MyCargo" })).toBeNull();

  // Pure token assertion: light mode uses structuralActionBg/Fg; dark mode uses accent/accentFg
  const lightPal = getThemePalette("light", "nord", "frost", 6);
  const lightOn = resolveFastshPresetCardStyles(lightPal, true);
  const lightOff = resolveFastshPresetCardStyles(lightPal, false);
  expect(lightOn.backgroundColor).toBe(lightPal.structuralActionBg);
  expect(lightOn.borderColor).toBe(lightPal.structuralActionBg);
  expect(lightOn.titleColor).toBe(lightPal.structuralActionFg);
  expect(lightOn.descColor).toBe(hexToRgba(lightPal.structuralActionFg, 0.86));
  expect(lightOff.backgroundColor).toBe(lightPal.bgInput);
  expect(lightOff.titleColor).toBe(lightPal.textPrimary);
  expect(lightOff.descColor).toBe(lightPal.textMuted);

  const darkPal = getThemePalette("dark", "nord", "frost", 6);
  const darkOn = resolveFastshPresetCardStyles(darkPal, true);
  const darkOff = resolveFastshPresetCardStyles(darkPal, false);
  expect(darkOn.backgroundColor).toBe(darkPal.accent);
  expect(darkOn.borderColor).toBe(darkPal.accent);
  expect(darkOn.titleColor).toBe(darkPal.accentFg);
  expect(darkOn.descColor).toBe(hexToRgba(darkPal.accentFg, 0.86));
  expect(darkOff.backgroundColor).toBe(darkPal.bgInput);
  expect(darkOff.titleColor).toBe(darkPal.textPrimary);
  expect(darkOff.descColor).toBe(darkPal.textMuted);

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-fastsh");
  await app.press("id:fastsh-card-header");
  await app.press("id:cargo-tool-card-header");

  // Active preset layout & selected accessibility state
  expect(app.layout("id:fastsh-preset-standard")).not.toBeNull();
  expect(app.layout("id:fastsh-preset-large-output")).not.toBeNull();
  expect(app.accessibility("id:fastsh-preset-standard")?.selected).toBe(true);
  expect(app.accessibility("id:fastsh-preset-large-output")?.selected).toBe(false);

  // Cargo card omits the old sub-caption row and directly fills resolvedTargetsDir into the input
  expect(app.layout("id:cargo-tool-effective-targets-row")).toBeNull();
  expect(app.layout("id:cargo-tool-effective-targets-path")).toBeNull();

  await app.host.send("anna.cargoToolStatus", {
    supported: true,
    enabled: true,
    installed: true,
    cargoHomeDir: null,
    effectiveTargetsDir: "C:\\Users\\dev\\.cargo\\targets",
    resolvedTargetsDir: "C:\\workspace\\SharedCargo\\huacnlee-targets",
  });
  expect(app.value("id:cargo-tool-home-input")).toBe(
    "C:\\workspace\\SharedCargo\\huacnlee-targets",
  );
  // Picking another folder via inline browser updates input immediately
  await app.press("id:cargo-tool-home-pick-btn");
  expect(app.layout("id:cargo-tool-home-browser")).not.toBeNull();
  await app.press("id:cargo-tool-home-use-dir-btn");
  expect(app.value("id:cargo-tool-home-input")).toBe("C:\\workspace\\SharedCargo\\huacnlee-targets");
});
