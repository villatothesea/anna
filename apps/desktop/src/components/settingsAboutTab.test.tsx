import { expect, open, test } from "nsh/test";
import { formatPlatformLabel } from "../../../../packages/shared/src/platform-label";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient } from "../client/types";
import {
  ANNA_DESKTOP_VERSION,
  ANNA_WEBSITE_URL,
  NSH_WEBSITE_URL,
  OPEN_SOURCE_NOTICES,
} from "./SettingsAboutTab";

const RPC_HOST = {
  handlers: {
    "anna.rpc": () => ({ ok: true }),
  },
};

test("formatPlatformLabel accurately distinguishes Windows 11/10 by build number and falls back to daemon osRelease", () => {
  // Windows 11 threshold: major === 10 && build >= 22000
  expect(
    formatPlatformLabel({
      os: "windows",
      version: "10.0.22000",
      arch: "x86_64",
    }),
  ).toBe("Windows 11 (x64)");

  expect(
    formatPlatformLabel({
      os: "windows",
      version: "10.0",
      arch: "x86_64",
      daemonOsPlatform: "win32",
      daemonOsRelease: "10.0.26300",
      daemonOsArch: "x64",
    }),
  ).toBe("Windows 11 (x64)");

  expect(
    formatPlatformLabel({
      os: "windows",
      version: "10.0",
      arch: "aarch64",
      daemonOsPlatform: "win32",
      daemonOsRelease: "10.0.22631",
      daemonOsArch: "arm64",
    }),
  ).toBe("Windows 11 (arm64)");

  // Windows 10: strictly build < 22000
  expect(
    formatPlatformLabel({
      os: "windows",
      version: "10.0",
      arch: "x86_64",
      daemonOsPlatform: "win32",
      daemonOsRelease: "10.0.19045",
      daemonOsArch: "x64",
    }),
  ).toBe("Windows 10 (x64)");

  expect(
    formatPlatformLabel({
      os: "windows",
      version: "10.0.21999",
      arch: "x64",
    }),
  ).toBe("Windows 10 (x64)");

  // Ambiguous "10.0" without build number (e.g. offline/demo before annad connects): never mislabel as Windows 10 / 10.0
  expect(
    formatPlatformLabel({
      os: "windows",
      version: "10.0",
      arch: "x86_64",
    }),
  ).toBe("Windows (x64)");

  // Mismatched daemon OS platform is ignored
  expect(
    formatPlatformLabel({
      os: "windows",
      version: "10.0",
      arch: "x86_64",
      daemonOsPlatform: "linux",
      daemonOsRelease: "6.8.0",
      daemonOsArch: "arm64",
    }),
  ).toBe("Windows (x64)");

  // Non-Windows platforms
  expect(
    formatPlatformLabel({
      os: "macos",
      version: "15.1",
      arch: "aarch64",
      daemonOsPlatform: "darwin",
      daemonOsRelease: "24.1.0",
      daemonOsArch: "arm64",
    }),
  ).toBe("macOS 15.1 (arm64)");

  expect(
    formatPlatformLabel({
      os: "linux",
      version: "0.0",
      arch: "x86_64",
      daemonOsPlatform: "linux",
      daemonOsRelease: "6.8.0",
      daemonOsArch: "x64",
    }),
  ).toBe("Linux 6.8.0 (x64)");
});

test("OPEN_SOURCE_NOTICES lists real dependencies, assets, and tools sorted strictly A-Z with standard licenses", () => {
  expect(ANNA_DESKTOP_VERSION).toBe("0.1.01");
  const byId = new Map(OPEN_SOURCE_NOTICES.map((item) => [item.id, item]));
  expect(OPEN_SOURCE_NOTICES.length).toBe(15);

  // Core runtime, bundled assets, and managed tools (no inspiration-only projects)
  expect(byId.get("acp-sdk")).toMatchObject({
    name: "Agent Client Protocol SDK (@agentclientprotocol/sdk)",
    license: "Apache-2.0",
  });
  expect(byId.get("bun")).toMatchObject({ name: "Bun", license: "MIT" });
  expect(byId.get("capacitor")).toMatchObject({ name: "Capacitor", license: "MIT" });
  expect(byId.get("croner")).toMatchObject({ name: "croner", license: "MIT" });
  expect(byId.get("fastsh")).toMatchObject({ name: "FastSH (QwinkleTee/fastsh)", license: "MIT" });
  expect(byId.get("helix-mono")).toMatchObject({ name: "Helix Mono", license: "SIL OFL 1.1" });
  expect(byId.get("huacnlee-cargo")).toMatchObject({
    name: "huacnlee/cargo",
    license: "MIT OR Apache-2.0",
  });
  expect(byId.get("jsqr")).toMatchObject({ name: "jsQR", license: "Apache-2.0" });
  expect(byId.get("mcp-sdk")).toMatchObject({
    name: "Model Context Protocol SDK (@modelcontextprotocol/sdk)",
    license: "MIT",
  });
  expect(byId.get("nsh")).toMatchObject({ name: "nsh", license: "Apache-2.0" });
  expect(byId.get("parse-diff")).toMatchObject({ name: "parse-diff", license: "MIT" });
  expect(byId.get("react")).toMatchObject({ name: "React", license: "MIT" });
  expect(byId.get("solar-icons")).toMatchObject({ name: "Solar Icons", license: "CC BY 4.0" });
  expect(byId.get("sqlite")).toMatchObject({ name: "SQLite", license: "Public Domain" });
  expect(byId.get("zod")).toMatchObject({ name: "Zod", license: "MIT" });
  expect(byId.has("eta")).toBe(false);
  expect(byId.has("noop")).toBe(false);
  expect(byId.has("orca")).toBe(false);

  // Strictly sorted A-Z (case-insensitive)
  for (let i = 1; i < OPEN_SOURCE_NOTICES.length; i += 1) {
    const prev = OPEN_SOURCE_NOTICES[i - 1]!.name.toLowerCase();
    const cur = OPEN_SOURCE_NOTICES[i]!.name.toLowerCase();
    expect(prev < cur).toBe(true);
    expect(OPEN_SOURCE_NOTICES[i - 1]!.name.localeCompare(OPEN_SOURCE_NOTICES[i]!.name, "en", { sensitivity: "base" })).toBeLessThan(0);
  }

  const allowedLicenses = new Set([
    "Apache-2.0",
    "CC BY 4.0",
    "MIT",
    "MIT OR Apache-2.0",
    "Public Domain",
    "SIL OFL 1.1",
  ]);
  for (const item of OPEN_SOURCE_NOTICES) {
    expect(allowedLicenses.has(item.license)).toBe(true);
  }
});

test("annaStore hydrates host osPlatform/osRelease/osArch from system.hello and preserves across system.status", async () => {
  const noop = () => false;
  const mockClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    async connect(onState) {
      onState("connecting");
      onState("connected");
      return "connected";
    },
    disconnect() {},
    sendRpc() {
      return true;
    },
    async callRpc<T>(method: string): Promise<T> {
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 9001,
          port: 48219,
          instanceId: "inst-win11",
          osPlatform: "win32",
          osRelease: "10.0.26300",
          osArch: "x64",
          currentSeqId: 1,
          syncMode: "delta_replay",
          missedEvents: [],
        } as T;
      }
      if (method === "system.status") {
        return {
          pid: 9001,
          port: 48219,
          uptimeMs: 1200,
          sqliteWalSeq: 1,
          activeProcesses: 0,
          mcpToolsCount: 34,
          breakerActive: false,
          totalCostUsd: 0,
          version: "1.0.0",
        } as T;
      }
      return {} as T;
    },
    openInIde: async () => false,
    hookList: noop,
    hookUpsert: noop,
    hookDelete: noop,
    hookToggle: noop,
    hookTest: noop,
    scheduleList: noop,
    scheduleUpsert: noop,
    scheduleDelete: noop,
    scheduleToggle: noop,
    scheduleRunNow: noop,
    cliAccountStatus: noop,
    cliLogin: noop,
    cliLogout: noop,
    cliSwitchAccount: noop,
    cliAddAccount: noop,
  };

  const store = createAnnaStore({
    client: mockClient,
    demoMode: false,
    reconnectBaseDelayMs: 60_000,
    bootProvidersMaxWaitMs: 0,
  });
  try {
    const ok = await store.connectDaemon();
    expect(ok).toBe(true);
    await new Promise((r) => setTimeout(r, 25));

    const info = store.daemonInfo();
    const st = store.daemonStatus();
    expect(info?.osPlatform).toBe("win32");
    expect(info?.osRelease).toBe("10.0.26300");
    expect(info?.osArch).toBe("x64");
    expect(st?.osRelease).toBe("10.0.26300");

    expect(
      formatPlatformLabel({
        os: "windows",
        version: "10.0",
        arch: "x86_64",
        daemonOsPlatform: st?.osPlatform ?? info?.osPlatform,
        daemonOsRelease: st?.osRelease ?? info?.osRelease,
        daemonOsArch: st?.osArch ?? info?.osArch,
      }),
    ).toBe("Windows 11 (x64)");
  } finally {
    store.disposeConnection();
  }
});

test("Settings -> About tab renders brand wordmark, TALK TO ME. alignment, Native Shell link, clean notices card, update check, and sidebar 4px gap in zh/en", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  // LeftSidebar master card: ΛNИΛ wordmark and TALK TO ME. have 4px gap and stay balanced inside 60px card
  const sidebarCard = app.layout("id:sidebar-card-anna");
  const sidebarWordmark = app.layout("id:sidebar-anna-wordmark");
  const sidebarSubtitle = app.layout("id:sidebar-anna-subtitle");
  expect(sidebarCard && sidebarWordmark && sidebarSubtitle).toBeTruthy();
  if (sidebarCard && sidebarWordmark && sidebarSubtitle) {
    expect(sidebarCard.height).toBe(60);
    const sidebarGap = sidebarSubtitle.y - (sidebarWordmark.y + sidebarWordmark.height);
    expect(Math.abs(sidebarGap - 4)).toBeLessThanOrEqual(1);
    const cardMidY = sidebarCard.y + sidebarCard.height / 2;
    const lockupMidY = (sidebarWordmark.y + sidebarSubtitle.y + sidebarSubtitle.height) / 2;
    expect(Math.abs(lockupMidY - cardMidY)).toBeLessThanOrEqual(2);
  }

  await app.press("id:topbar-settings-btn");

  // About tab appears at the end of the settings tab strip and fits without clipping
  const aboutTab = app.layout("id:settings-tab-about");
  const pluginsTab = app.layout("id:settings-tab-plugins");
  const strip = app.layout("id:settings-tabs-strip");
  expect(aboutTab).not.toBeNull();
  expect(pluginsTab).not.toBeNull();
  expect(strip).not.toBeNull();
  if (aboutTab && pluginsTab && strip) {
    expect(aboutTab.clipped).toBe(false);
    expect(aboutTab.x).toBeGreaterThanOrEqual(pluginsTab.x + pluginsTab.width - 1);
    expect(aboutTab.x + aboutTab.width).toBeLessThanOrEqual(strip.x + strip.width + 1);
  }
  expect(app.texts()).toContain("关于");

  // Switch to About tab
  await app.press("id:settings-tab-about");
  expect(app.layout("id:settings-about-tab")).not.toBeNull();
  expect(app.layout("id:settings-about-hero-card")).not.toBeNull();
  const aboutWordmark = app.layout("id:settings-about-wordmark");
  const aboutSubtitle = app.layout("id:settings-about-subtitle");
  const aboutMetaStrip = app.layout("id:settings-about-meta-strip");
  const aboutCheckBtn = app.layout("id:settings-about-check-update-btn");
  expect(aboutWordmark).not.toBeNull();
  expect(aboutSubtitle).not.toBeNull();
  expect(aboutMetaStrip).not.toBeNull();
  expect(aboutCheckBtn).not.toBeNull();
  expect(app.accessibility("id:settings-about-brand-lockup")?.label).toBe("Λ N И Λ");
  expect(app.layout("id:settings-about-version-badge")).not.toBeNull();
  expect(app.layout("id:settings-about-version-value")).not.toBeNull();
  expect(app.layout("id:settings-about-platform-value")).not.toBeNull();
  expect(app.layout("id:settings-about-engine-value")).not.toBeNull();
  expect(app.layout("id:settings-about-nsh-card")).not.toBeNull();

  // Pixel-exact left-edge alignment across ΛNИΛ wordmark, TALK TO ME., meta strip border, and Check Updates button
  if (aboutWordmark && aboutSubtitle && aboutMetaStrip && aboutCheckBtn) {
    expect(aboutWordmark.x).toBe(aboutSubtitle.x);
    expect(aboutSubtitle.x).toBe(aboutMetaStrip.x);
    expect(aboutMetaStrip.x).toBe(aboutCheckBtn.x);
    const heroSubtitleGap = aboutSubtitle.y - (aboutWordmark.y + aboutWordmark.height);
    expect(heroSubtitleGap).toBeGreaterThanOrEqual(5);
    expect(heroSubtitleGap).toBeLessThanOrEqual(7);
  }

  // Top action row: only Check Updates and Website buttons (no Open Source Notices shortcut button)
  expect(app.layout("id:settings-about-notices-btn")).toBeNull();
  const websiteBtn = app.layout("id:settings-about-website-btn");
  const websiteLogo = app.layout("id:settings-about-website-logo");
  expect(websiteBtn).not.toBeNull();
  expect(websiteLogo).not.toBeNull();
  if (websiteBtn && websiteLogo) {
    expect(websiteLogo.width).toBe(46);
    expect(websiteLogo.height).toBe(8);
    expect(websiteLogo.clipped).toBe(false);
    // Vertically centered inside Website button
    const btnMidY = websiteBtn.y + websiteBtn.height / 2;
    const logoMidY = websiteLogo.y + websiteLogo.height / 2;
    expect(Math.abs(logoMidY - btnMidY)).toBeLessThanOrEqual(1);
    // Horizontal ANNA brand logo has all 4 Λ N И Λ glyphs without clipping
    for (let i = 0; i < 4; i += 1) {
      const glyph = app.layout(`id:settings-about-website-logo-glyph-${i}`);
      expect(glyph).not.toBeNull();
      expect(glyph?.clipped).toBe(false);
    }
  }
  expect(ANNA_WEBSITE_URL).toBe("https://anna.quair.one");
  await app.press("id:settings-about-website-btn");
  expect(app.openedUrls()).toContain("https://anna.quair.one");

  // nsh credit card: no leading bolt icon box (title flush with hero left edge), right-side Native Shell SVG logo + link
  const nshTitle = app.layout("id:settings-about-nsh-title");
  const nshLink = app.layout("id:settings-about-nsh-link");
  const nshLogo = app.layout("id:settings-about-nsh-logo");
  expect(nshTitle && nshLink && nshLogo).toBeTruthy();
  if (aboutWordmark && nshTitle && nshLink && nshLogo) {
    expect(nshTitle.x).toBe(aboutWordmark.x);
    expect(nshLogo.width).toBe(16);
    expect(nshLogo.height).toBe(16);
    expect(nshLink.x).toBeGreaterThanOrEqual(nshTitle.x + nshTitle.width);
  }
  expect(app.accessibility("id:settings-about-nsh-link")?.role).toBe("link");

  // Clicking Native Shell link opens https://nsh.dev via system external URL opener
  await app.press("id:settings-about-nsh-link");
  expect(app.openedUrls()).toContain(NSH_WEBSITE_URL);

  const zhJoined = app.texts().join("\n");
  expect(zhJoined).toContain("v0.1.01");
  expect(zhJoined).toContain("TALK TO ME.");
  expect(zhJoined).not.toContain("本地优先 · 两层直控 AI 软件工程编排指挥台");
  expect(zhJoined).toContain("nsh · Rust Native GPUI / Direct2D");
  expect(zhJoined).toContain("基于 nsh 原生渲染引擎构建");
  expect(zhJoined).toContain("Native Shell");
  expect(zhJoined).toContain("检查更新");
  expect(zhJoined).toContain("访问官网");
  expect(zhJoined).toContain("开源致谢");
  expect(zhJoined).toContain("按项目名称首字母顺序排列（A–Z）");
  expect(zhJoined).not.toContain("THIRD_PARTY_NOTICES");
  // Never mislabel Windows as "Windows 10.0"
  expect(zhJoined).not.toContain("Windows 10.0");

  // Notices drawer: expanded by default, title flush with hero left edge, lists all 15 items strictly A-Z
  const noticesTitle = app.layout("id:settings-about-notices-title");
  expect(noticesTitle).not.toBeNull();
  expect(app.layout("id:settings-about-notices-sort-note")).not.toBeNull();
  if (aboutWordmark && noticesTitle) {
    expect(noticesTitle.x).toBe(aboutWordmark.x);
  }
  expect(app.layout("id:settings-about-notices-body")).not.toBeNull();
  for (const item of OPEN_SOURCE_NOTICES) {
    expect(app.layout(`id:settings-about-notice-${item.id}`)).not.toBeNull();
  }
  const noticesTexts = app.texts().join("\n");
  expect(noticesTexts).toContain("Helix Mono");
  expect(noticesTexts).toContain("Bun");
  expect(noticesTexts).toContain("@modelcontextprotocol/sdk");
  expect(noticesTexts).toContain("@agentclientprotocol/sdk");
  expect(noticesTexts).toContain("Capacitor");
  expect(noticesTexts).toContain("jsQR");
  expect(noticesTexts).toContain("huacnlee/cargo");
  expect(noticesTexts).toContain("Solar Icons");
  expect(noticesTexts).toContain("SQLite");
  expect(noticesTexts).not.toContain("0xfe-project/eta");
  expect(noticesTexts).not.toContain("huacnlee/noop");
  expect(noticesTexts).not.toContain("stablyai/orca");
  expect(noticesTexts).not.toContain("JetBrains Mono");
  const expandedCard = app.layout("id:settings-about-notices-card");
  expect(expandedCard).not.toBeNull();

  // Collapse notices card via toggle row and verify zero phantom bottom gap
  await app.press("id:settings-about-notices-toggle");
  const collapsedCard = app.layout("id:settings-about-notices-card");
  const collapsedToggle = app.layout("id:settings-about-notices-toggle");
  expect(collapsedCard).not.toBeNull();
  expect(collapsedToggle).not.toBeNull();
  if (collapsedCard && collapsedToggle && expandedCard) {
    const topInset = collapsedToggle.y - collapsedCard.y;
    const bottomInset =
      collapsedCard.y + collapsedCard.height - (collapsedToggle.y + collapsedToggle.height);
    expect(Math.abs(topInset - bottomInset)).toBeLessThanOrEqual(1);
    expect(collapsedCard.height).toBeLessThan(expandedCard.height);
  }

  // Re-expand notices card via toggle row
  await app.press("id:settings-about-notices-toggle");
  expect(app.layout("id:settings-about-notices-body")).not.toBeNull();
  const reexpandedCard = app.layout("id:settings-about-notices-card");
  expect(reexpandedCard).not.toBeNull();
  if (reexpandedCard && expandedCard) {
    expect(Math.abs(reexpandedCard.height - expandedCard.height)).toBeLessThanOrEqual(1);
  }

  // Check for Updates dispatches system.updateStatus with { force: true } and shows feedback
  await app.press("id:settings-about-check-update-btn");
  expect(app.layout("id:settings-about-update-feedback")).not.toBeNull();
  const updateRpc = app.host
    .posts()
    .find(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "system.updateStatus",
    );
  expect(updateRpc).toBeDefined();
  expect((updateRpc?.data as { params?: { force?: boolean } })?.params?.force).toBe(true);

  // When a portable update is available, banner & Update Now CTA appear and trigger system.triggerUpdate
  await app.host.send("anna.event", {
    type: "system.updateAvailable",
    payload: {
      supported: true,
      available: true,
      currentCommit: "16afc25",
      latestCommit: "9f3b210",
      latestSubject: "feat(desktop): about tab & fastsh update",
      sourceRepoPath: "E:\\repo",
      installDir: "E:\\portable",
    },
  });
  expect(app.layout("id:settings-about-update-banner")).not.toBeNull();
  expect(app.layout("id:settings-about-apply-update-btn")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("16afc25 → 9f3b210");

  await app.press("id:settings-about-apply-update-btn");
  const triggerRpc = app.host
    .posts()
    .find(
      (p) =>
        p.name === "anna.rpc" &&
        (p.data as { method?: string })?.method === "system.triggerUpdate",
    );
  expect(triggerRpc).toBeDefined();

  // Switch to English locale and verify bilingual About tab
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");
  const enJoined = app.texts().join("\n");
  expect(enJoined).toContain("About");
  expect(enJoined).toContain("TALK TO ME.");
  expect(enJoined).not.toContain("Local-First · Two-Layer AI Software Engineering Orchestrator");
  expect(enJoined).toContain("Powered by nsh Native Engine");
  expect(enJoined).toContain("Native Shell");
  expect(enJoined).toContain("Check Updates");
  expect(enJoined).toContain("Website");
  expect(enJoined).toContain("v0.1.01");
  expect(enJoined).toContain("Open Source Notices");
  expect(enJoined).toContain("Listed alphabetically by project name (A–Z)");
  expect(enJoined).not.toContain("THIRD_PARTY_NOTICES");
});

test("Settings -> About tab handles GitHub Releases fallback updates (download link + up-to-date state) without triggering local upgrade", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-about");

  // 1. GitHub Releases reports a newer version -> shows version diff & Download button (hides local Apply & TopBar upgrade button)
  const releaseUrl = "https://github.com/villatothesea/anna/releases/tag/v0.1.01";
  await app.host.send("anna.event", {
    type: "system.updateAvailable",
    payload: {
      supported: true,
      available: true,
      source: "github",
      currentVersion: "0.1.01",
      latestVersion: "v0.1.02",
      latestSubject: "Dual-track updates",
      releaseUrl,
      currentCommit: null,
      latestCommit: null,
      sourceRepoPath: null,
      installDir: null,
    },
  });

  expect(app.layout("id:topbar-update-btn")).toBeNull();
  expect(app.layout("id:settings-about-update-banner")).not.toBeNull();
  expect(app.layout("id:settings-about-apply-update-btn")).toBeNull();
  expect(app.layout("id:settings-about-download-update-btn")).not.toBeNull();
  const zhGhTexts = app.texts().join("\n");
  expect(zhGhTexts).toContain("v0.1.01 → v0.1.02");
  expect(zhGhTexts).toContain("Dual-track updates");
  expect(zhGhTexts).toContain("前往下载");

  await app.press("id:settings-about-download-update-btn");
  expect(app.openedUrls()).toContain(releaseUrl);
  expect(
    app.host
      .posts()
      .some(
        (p) =>
          p.name === "anna.rpc" &&
          (p.data as { method?: string })?.method === "system.triggerUpdate",
      ),
  ).toBe(false);

  // Switch to English and check Download label
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");
  expect(app.texts().join("\n")).toContain("Download");

  // 2. GitHub Releases reports same version -> banner disappears and friendly up-to-date message appears after checking
  await app.press("id:settings-about-check-update-btn");
  await app.host.send("anna.event", {
    type: "system.updateAvailable",
    payload: {
      supported: true,
      available: false,
      source: "github",
      currentVersion: "0.1.01",
      latestVersion: "v0.1.01",
      releaseUrl: "https://github.com/villatothesea/anna/releases/tag/v0.1.01",
      currentCommit: null,
      latestCommit: null,
      sourceRepoPath: null,
      installDir: null,
    },
  });
  expect(app.layout("id:settings-about-update-banner")).toBeNull();
  expect(app.layout("id:settings-about-update-feedback")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("You are on the latest version");

  // Switch back to Chinese and verify zh up-to-date text
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-zh");
  expect(app.texts().join("\n")).toContain("当前已是最新版本");
});
