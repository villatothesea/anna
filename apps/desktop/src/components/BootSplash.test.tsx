import "../client/registerDemoFixtures";
import { Storage } from "nsh";
import { expect, open, test } from "nsh/test";
import {
  BOOT_OFFLINE_THRESHOLD_MS,
  BOOT_PROVIDERS_MAX_WAIT_MS,
  createAnnaStore,
  isHeadlessTestNetworkRefused,
  LOCAL_USAGE_PROBE_DRIVERS,
  resolveMonotonicBootProgress,
} from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";
import {
  BOOT_THEME_STORAGE_KEYS,
  detectUnsyncedLegacyTriRolePreset,
  isBootThemePrefsHydrated,
  LOCALE_STORAGE_KEY,
  parseBootThemePrefs,
  persistBootThemeField,
  preloadBootThemePrefs,
  readCachedBootLocale,
  readCachedBootThemePrefs,
  resetBootThemePrefsForTest,
  THEME_ACCENT_STORAGE_KEY,
  THEME_CATALOG_STORAGE_KEY,
  THEME_CORNER_RADIUS_STORAGE_KEY,
  THEME_CORNER_STYLE_STORAGE_KEY,
  THEME_MODE_STORAGE_KEY,
  THEME_SIDEBAR_RAIL_STORAGE_KEY,
  THEME_SURFACE_STORAGE_KEY,
  THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY,
  THEME_TRI_ROLE_PRESET_STORAGE_KEY,
} from "../theme/bootThemePrefs";
import {
  BUILTIN_TRI_ROLE_PRESETS,
  THEME_SURFACE_SCHEMA_URI,
  getThemePalette,
  mergeThemeCatalog,
  parseThemeTokenFile,
  themeLoadErrors,
} from "../theme/nord";
import {
  BOOT_FADE_DURATION_MS,
  BOOT_GLYPH_SIZE,
  BOOT_GLYPH_SPIN_MS,
  BOOT_GLYPH_STAGGER_MS,
  BOOT_LOGO_GLYPHS,
  BOOT_LOOP_CYCLE_MS,
  BOOT_LOOP_PAUSE_MS,
  BOOT_PROGRESS_TRACK_WIDTH,
  BOOT_WAVE_DURATION_MS,
  buildBootLogoGlyphSpecs,
  formatBootDetail,
  isBootOfflineEligible,
  resolveBootSplashThemeColors,
} from "./BootSplash";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (err: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeBootClient() {
  let stateCb: ((s: DaemonConnectionState) => void) | null = null;
  let eventCb: ((evt: unknown) => void) | null = null;
  let lastErr: string | null = null;
  const connectCalls: Array<Deferred<DaemonConnectionState>> = [];
  const sentRpcs: Array<{ method: string; params: Record<string, unknown> }> = [];
  const rpcCalls: Array<{
    method: string;
    params: Record<string, unknown>;
    deferred: Deferred<unknown>;
  }> = [];

  const client: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => lastErr,
    connect(onStateChange, onEvent) {
      stateCb = onStateChange;
      eventCb = onEvent ?? null;
      onStateChange("connecting");
      const d = deferred<DaemonConnectionState>();
      connectCalls.push(d);
      return d.promise.then((st) => {
        onStateChange(st);
        return st;
      });
    },
    disconnect() {
      // no-op for fake client
    },
    sendRpc: (method, params = {}) => {
      sentRpcs.push({ method, params });
      return true;
    },
    callRpc<T>(method: string, params: Record<string, unknown> = {}) {
      const d = deferred<unknown>();
      rpcCalls.push({ method, params, deferred: d });
      return d.promise as Promise<T>;
    },
    openInIde: async () => true,
    hookList: () => true,
    hookUpsert: () => true,
    hookDelete: () => true,
    hookToggle: () => true,
    hookTest: () => true,
    scheduleList: () => true,
    scheduleUpsert: () => true,
    scheduleDelete: () => true,
    scheduleToggle: () => true,
    scheduleRunNow: () => true,
    cliAccountStatus: () => true,
    cliLogin: () => true,
    cliLogout: () => true,
    cliSwitchAccount: () => true,
    cliAddAccount: () => true,
  };

  return {
    client,
    connectCalls,
    rpcCalls,
    sentRpcs,
    setLastError(err: string | null) {
      lastErr = err;
    },
    emitMidSessionDrop() {
      stateCb?.("mock");
    },
    emitServerEvent(evt: unknown) {
      eventCb?.(evt);
    },
    findRpc(method: string) {
      return rpcCalls.filter((c) => c.method === method);
    },
  };
}

test("BootSplash pure specs: 4 staggered clockwise Λ N И Λ vector glyphs & localized detail formatter", () => {
  expect(BOOT_LOGO_GLYPHS.map((g) => g.glyph)).toEqual(["Λ", "N", "И", "Λ"]);
  expect(BOOT_GLYPH_SIZE).toBe(64);
  expect(BOOT_FADE_DURATION_MS).toBeGreaterThanOrEqual(260);
  expect(BOOT_FADE_DURATION_MS).toBeLessThanOrEqual(320);
  expect(BOOT_OFFLINE_THRESHOLD_MS).toBeGreaterThanOrEqual(8000);
  expect(BOOT_OFFLINE_THRESHOLD_MS).toBeLessThanOrEqual(10000);
  expect(BOOT_PROVIDERS_MAX_WAIT_MS).toBeLessThanOrEqual(2000);

  expect(BOOT_LOOP_PAUSE_MS).toBe(1000);
  expect(BOOT_WAVE_DURATION_MS).toBe(BOOT_GLYPH_STAGGER_MS * 3 + BOOT_GLYPH_SPIN_MS);
  expect(BOOT_LOOP_CYCLE_MS).toBe(BOOT_WAVE_DURATION_MS + BOOT_LOOP_PAUSE_MS);

  const specs = buildBootLogoGlyphSpecs();
  expect(specs.length).toBe(4);
  expect(specs.map((s) => s.glyph)).toEqual(["Λ", "N", "И", "Λ"]);
  expect(specs.map((s) => s.delayMs)).toEqual([
    0,
    BOOT_GLYPH_STAGGER_MS,
    BOOT_GLYPH_STAGGER_MS * 2,
    BOOT_GLYPH_STAGGER_MS * 3,
  ]);
  for (let idx = 0; idx < specs.length; idx += 1) {
    const s = specs[idx]!;
    expect(s.durationMs).toBe(BOOT_GLYPH_SPIN_MS);
    expect(s.pauseMs).toBe(BOOT_LOOP_PAUSE_MS);
    expect(s.cycleDurationMs).toBe(BOOT_LOOP_CYCLE_MS);
    expect(s.initial.opacity).toBe(0);
    expect(s.initial.scale).toBeLessThan(1);

    const enterKf = s.enter.keyframes as Record<string, Array<{ offset?: number; value: number | string }>>;
    expect(enterKf.opacity?.[0]?.value).toBe(0);
    expect(enterKf.opacity?.[enterKf.opacity.length - 1]?.value).toBe(1);
    expect(enterKf.scale?.[enterKf.scale.length - 1]?.value).toBe(1);
    expect(enterKf.translateY?.[enterKf.translateY.length - 1]?.value).toBe(0);

    // Infinite synchronized clockwise rotation loop with 1s upright rest after all 4 letters finish
    expect(s.loop.iterations).toBe("infinite");
    expect(s.loop.duration).toBe(BOOT_LOOP_CYCLE_MS);
    const loopKf = s.loop.keyframes as Record<string, Array<{ offset?: number; value: number | string }>>;
    const rot = loopKf.rotate ?? [];
    expect(rot[0]?.offset).toBe(0);
    expect(rot[0]?.value).toBe("0deg");
    expect(rot[rot.length - 1]?.offset).toBe(1);
    expect(rot[rot.length - 1]?.value).toBe("360deg");

    // Verify spin window ends before 1s rest plateau (last glyph finishes at BOOT_WAVE_DURATION_MS)
    const spinEndFrame = rot[rot.length - 2];
    expect(spinEndFrame?.value).toBe("360deg");
    const expectedEndOffset = (idx * BOOT_GLYPH_STAGGER_MS + BOOT_GLYPH_SPIN_MS) / BOOT_LOOP_CYCLE_MS;
    expect(Math.abs((spinEndFrame?.offset ?? 0) - expectedEndOffset)).toBeLessThan(1e-9);
  }
  // Pause between last glyph finishing and cycle restart is exactly 1000ms
  const lastLoopRot = (
    specs[3]!.loop.keyframes as Record<string, Array<{ offset?: number; value: number | string }>>
  ).rotate!;
  const pauseMs = Math.round((1 - (lastLoopRot[lastLoopRot.length - 2]?.offset ?? 0)) * BOOT_LOOP_CYCLE_MS);
  expect(pauseMs).toBe(1000);

  expect(
    formatBootDetail(
      { ready: false, percent: 62, stageKey: "boot.stage.history", detail: "3:5", error: null },
      "zh",
    ),
  ).toBe("已同步 3 个项目 · 5 个子代理");
  expect(
    formatBootDetail(
      { ready: false, percent: 62, stageKey: "boot.stage.history", detail: "3:5", error: null },
      "en",
    ),
  ).toBe("Synced 3 projects · 5 sub-agents");
  expect(
    formatBootDetail(
      { ready: false, percent: 86, stageKey: "boot.stage.providers", detail: "4", error: null },
      "zh",
    ),
  ).toBe("4 个本机 CLI 就绪");
  expect(
    formatBootDetail(
      { ready: false, percent: 86, stageKey: "boot.stage.providers", detail: "4", error: null },
      "en",
    ),
  ).toBe("4 local CLI providers ready");
  expect(
    formatBootDetail(
      { ready: false, percent: 12, stageKey: "boot.stage.connecting", detail: "ws://127.0.0.1:48219/ws", error: null },
      "zh",
    ),
  ).toBe("ws://127.0.0.1:48219/ws");
});

test("Boot progress state machine: real 5-stage async progression, bounded provider sync, and zero splash relapse on reconnect", async () => {
  // 1. Demo mode is immediately ready (never blocks interactive tests)
  const demoStore = createAnnaStore({ demoMode: true });
  expect(demoStore.bootProgress()).toEqual({
    ready: true,
    percent: 100,
    stageKey: "boot.stage.ready",
    error: null,
  });

  // 2. Real mode advances strictly along real async boundaries
  const fake = createFakeBootClient();
  const store = createAnnaStore({
    client: fake.client,
    demoMode: false,
    bootProvidersMaxWaitMs: 60,
  });

  expect(store.bootProgress().ready).toBe(false);
  expect(store.bootProgress().stageKey).toBe("boot.stage.connecting");

  store.connectDaemon();
  expect(store.bootProgress().stageKey).toBe("boot.stage.connecting");
  expect(store.bootProgress().percent).toBe(12);

  // Stage 1 -> Stage 2 (socket opens -> system.hello in flight)
  fake.connectCalls[0]!.resolve("connected");
  await tick();
  expect(store.bootProgress().ready).toBe(false);
  expect(store.bootProgress().stageKey).toBe("boot.stage.handshake");
  expect(store.bootProgress().percent).toBe(34);
  expect(fake.findRpc("system.hello").length).toBe(1);

  // Stage 2 -> Stage 3 (full_snapshot hydrated -> chat.history + drafts in flight)
  fake.findRpc("system.hello")[0]!.deferred.resolve({
    daemonVersion: "1.0.0",
    pid: 1234,
    port: 48219,
    instanceId: "inst-1",
    currentSeqId: 42,
    syncMode: "full_snapshot",
    snapshot: {
      systemState: { breakerActive: false, annaCliDriver: "claude" },
      recentAnnaMessages: [],
      projects: [],
      cliSupply: [{ id: "claude", available: true, version: "1.0.0", models: [] }],
    },
  });
  await tick();
  expect(store.bootProgress().ready).toBe(false);
  expect(store.bootProgress().stageKey).toBe("boot.stage.history");
  expect(store.bootProgress().percent).toBe(62);
  expect(store.bootProgress().detail).toBe("0:0");
  expect(fake.findRpc("chat.history").length).toBe(1);

  // Stage 3 -> Stage 4 (chat.history finishes -> cli.usage in flight with bounded wait)
  fake.findRpc("chat.history")[0]!.deferred.resolve({ messages: [], hasMore: false });
  await tick();
  expect(store.bootProgress().ready).toBe(false);
  expect(store.bootProgress().stageKey).toBe("boot.stage.providers");
  expect(store.bootProgress().percent).toBe(86);
  expect(fake.findRpc("cli.usage").length).toBe(LOCAL_USAGE_PROBE_DRIVERS.length);

  // Even if cli.usage never resolves immediately, bounded wait (60ms) completes boot cleanly!
  await tick(90);
  expect(store.bootProgress().ready).toBe(true);
  expect(store.bootProgress().percent).toBe(100);
  expect(store.bootProgress().stageKey).toBe("boot.stage.ready");

  // Mid-session disconnect + reconnect MUST NOT re-show BootSplash
  fake.emitMidSessionDrop();
  await tick();
  expect(store.bootProgress().ready).toBe(true);
  expect(store.bootProgress().percent).toBe(100);

  store.disposeConnection();
});

test("Boot progress offline recovery: retryBootConnection & dismissBootSplash work cleanly", async () => {
  const fake = createFakeBootClient();
  const store = createAnnaStore({ client: fake.client, demoMode: false });

  store.connectDaemon();
  fake.setLastError("ECONNREFUSED 127.0.0.1:48219");
  fake.connectCalls[0]!.resolve("mock");
  await tick();

  expect(store.bootProgress().ready).toBe(false);
  expect(store.bootProgress().stageKey).toBe("boot.stage.offline");
  expect(store.bootProgress().error).toBe("ECONNREFUSED 127.0.0.1:48219");

  // Manual Retry resets error and initiates a fresh connection attempt immediately
  store.retryBootConnection();
  expect(store.bootProgress().stageKey).toBe("boot.stage.connecting");
  expect(store.bootProgress().error).toBeNull();
  expect(fake.connectCalls.length).toBe(2);

  // User clicks "Enter Workspace" while offline -> immediately marks ready + bypassed
  store.dismissBootSplash();
  expect(store.bootProgress().ready).toBe(true);
  expect(store.bootProgress().percent).toBe(100);
  expect(store.bootProgress().bypassed).toBe(true);

  store.disposeConnection();
});

test("Headless test network detection distinguishes nsh test sandbox from real daemon offline errors", async () => {
  expect(
    isHeadlessTestNetworkRefused(
      'ws://127.0.0.1:48219/ws: a test\'s app reaches the network only with `open(entry, { network: "live" })`',
    ),
  ).toBe(true);
  expect(isHeadlessTestNetworkRefused("ECONNREFUSED 127.0.0.1:48219")).toBe(false);
  expect(isHeadlessTestNetworkRefused("Connection timeout")).toBe(false);
  expect(isHeadlessTestNetworkRefused("WebSocket error")).toBe(false);
  expect(isHeadlessTestNetworkRefused(null)).toBe(false);

  // Verify real store auto-bypasses when headless test sandbox blocks network
  const fake = createFakeBootClient();
  const store = createAnnaStore({ client: fake.client, demoMode: false });
  store.connectDaemon();
  fake.setLastError(
    'ws://127.0.0.1:48219/ws: a test\'s app reaches the network only with `open(entry, { network: "live" })`',
  );
  fake.connectCalls[0]!.resolve("mock");
  await tick();
  expect(store.bootProgress().ready).toBe(true);
  expect(store.bootProgress().bypassed).toBe(true);
  store.disposeConnection();
});

test("BootSplash UI: 4 Λ N И Λ vector glyphs, live progress bar + zh/en copy, offline Retry / Enter Now, and smooth unmount", async () => {
  const app = await open("./BootSplash.fixture.tsx", {
    width: 1200,
    height: 800,
    platform: "windows",
    host: { params: {} },
  });

  // 1. All 4 vector glyphs & progress elements rendered on mount
  expect(app.layout("id:boot-splash-root")).not.toBeNull();
  expect(app.layout("id:boot-logo-row")).not.toBeNull();
  for (let i = 0; i < 4; i++) {
    const g = app.layout(`id:boot-logo-glyph-${i}`);
    expect(g).not.toBeNull();
    if (g) {
      expect(g.width).toBe(BOOT_GLYPH_SIZE);
      expect(g.height).toBe(BOOT_GLYPH_SIZE);
    }
  }
  const track = app.layout("id:boot-progress-track");
  expect(track).not.toBeNull();
  if (track) {
    expect(track.width).toBe(BOOT_PROGRESS_TRACK_WIDTH);
  }
  expect(app.texts().join("\n")).toContain("正在连接本地守护进程 annad...");
  expect(app.texts()).toContain("12%");

  // 2. Advance real stage & switch locale zh -> en
  await app.host.send("boot.setProgress", {
    ready: false,
    percent: 62,
    stageKey: "boot.stage.history",
    detail: "2:4",
    error: null,
  });
  await app.wait(30);
  expect(app.texts().join("\n")).toContain("正在加载会话历史与未发送草稿...");
  expect(app.texts().join("\n")).toContain("已同步 2 个项目 · 4 个子代理");
  expect(app.texts()).toContain("62%");

  const fill62 = app.layout("id:boot-progress-fill");
  expect(fill62).not.toBeNull();
  if (fill62) {
    expect(fill62.width).toBeGreaterThan(180);
    expect(fill62.width).toBeLessThan(210);
  }

  await app.host.send("boot.setLocale", "en");
  await app.host.send("boot.setTheme", { mode: "light", surface: "catppuccin", corner: "rounded" });
  await app.wait(30);
  expect(app.texts().join("\n")).toContain("Loading active chat history & unsent drafts...");
  expect(app.texts().join("\n")).toContain("Synced 2 projects · 4 sub-agents");

  // 3. Offline timeout (180ms in fixture) reveals Retry + Enter Workspace buttons
  await app.host.send("boot.setProgress", {
    ready: false,
    percent: 14,
    stageKey: "boot.stage.offline",
    detail: "ws://127.0.0.1:48219/ws",
    error: "ECONNREFUSED",
  });
  await app.wait(220);
  expect(app.layout("id:boot-offline-panel")).not.toBeNull();
  expect(app.layout("id:boot-retry-btn")).not.toBeNull();
  expect(app.layout("id:boot-enter-now-btn")).not.toBeNull();

  // Clicking Retry hides offline card and invokes onRetry
  await app.press("id:boot-retry-btn");
  await app.wait(20);
  expect(app.layout("id:boot-offline-panel")).toBeNull();
  expect(app.texts().join("\n")).toContain("retry:1|enter:0|mounted:1");

  // Theme-reactive splash backdrop & normal progress accent (offline panel just cleared -> fresh 180ms window)
  const normHex = (val: unknown): string => {
    const s = String(val ?? "").toLowerCase();
    return s.length === 9 && s.endsWith("ff") ? s.slice(0, 7) : s;
  };
  await app.host.send("boot.setTheme", {
    mode: "light",
    triRolePreset: "forest",
    sidebarRailStyle: "dark",
  });
  expect(normHex(app.viewStyle("id:boot-splash-root")?.backgroundColor)).toBe("#3b564d");
  expect(normHex(app.viewStyle("id:boot-progress-fill")?.backgroundColor)).toBe("#c89b2b");

  await app.host.send("boot.setTheme", {
    mode: "dark",
    triRolePreset: "ocean",
    sidebarRailStyle: "dark",
  });
  expect(normHex(app.viewStyle("id:boot-splash-root")?.backgroundColor)).toBe("#16212c");
  expect(normHex(app.viewStyle("id:boot-progress-fill")?.backgroundColor)).toBe("#e67d55");

  // Transitioning from connecting to handshake/history/providers must suppress offline notice
  expect(isBootOfflineEligible({ ready: false, stageKey: "boot.stage.connecting" })).toBe(true);
  expect(isBootOfflineEligible({ ready: false, stageKey: "boot.stage.offline" })).toBe(true);
  expect(isBootOfflineEligible({ ready: false, stageKey: "boot.stage.handshake" })).toBe(false);
  expect(isBootOfflineEligible({ ready: false, stageKey: "boot.stage.history" })).toBe(false);
  expect(isBootOfflineEligible({ ready: false, stageKey: "boot.stage.providers" })).toBe(false);
  expect(isBootOfflineEligible({ ready: true, stageKey: "boot.stage.ready" })).toBe(false);
  expect(isBootOfflineEligible({ ready: true, stageKey: "boot.stage.connecting" })).toBe(false);

  // Clear wait for offline card -> click Enter Workspace -> splash fades out & unmounts, workspace shows
  await app.wait(220);
  expect(app.layout("id:boot-enter-now-btn")).not.toBeNull();
  await app.press("id:boot-enter-now-btn");
  await app.wait(200);
  expect(app.layout("id:boot-splash-root")).toBeNull();
  expect(app.layout("id:boot-fixture-workspace")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("WORKSPACE_READY");
  expect(app.texts().join("\n")).toContain("retry:1|enter:1|mounted:0");
});

test("BootSplash offline timer is suppressed during post-connect sync (handshake/history/providers) and re-arms if dropped back to offline", async () => {
  const app = await open("./BootSplash.fixture.tsx", {
    width: 1200,
    height: 800,
    platform: "windows",
    host: { params: {} },
  });

  // Starts in connecting (offlineThresholdMs = 180ms). Move to handshake before threshold expires.
  await app.wait(40);
  await app.host.send("boot.setProgress", {
    ready: false,
    percent: 34,
    stageKey: "boot.stage.handshake",
    detail: "ws://127.0.0.1:48219/ws",
    error: null,
  });
  await app.wait(240);
  expect(app.layout("id:boot-offline-panel")).toBeNull();

  // Remain in history and providers longer than the threshold -> still NO offline panel!
  await app.host.send("boot.setProgress", {
    ready: false,
    percent: 62,
    stageKey: "boot.stage.history",
    detail: "3:5",
    error: null,
  });
  await app.wait(240);
  expect(app.layout("id:boot-offline-panel")).toBeNull();

  await app.host.send("boot.setProgress", {
    ready: false,
    percent: 86,
    stageKey: "boot.stage.providers",
    detail: "2",
    error: null,
  });
  await app.wait(240);
  expect(app.layout("id:boot-offline-panel")).toBeNull();

  // Handshake/sync drops back to offline -> timer freshly arms and shows panel after threshold
  await app.host.send("boot.setProgress", {
    ready: false,
    percent: 14,
    stageKey: "boot.stage.offline",
    detail: "ws://127.0.0.1:48219/ws",
    error: "Handshake timeout",
  });
  expect(app.layout("id:boot-offline-panel")).toBeNull();
  await app.wait(240);
  expect(app.layout("id:boot-offline-panel")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("Handshake timeout");

  // Reconnecting into handshake immediately dismisses the offline panel and keeps it suppressed
  await app.host.send("boot.setProgress", {
    ready: false,
    percent: 34,
    stageKey: "boot.stage.handshake",
    detail: "ws://127.0.0.1:48219/ws",
    error: null,
  });
  await app.wait(240);
  expect(app.layout("id:boot-offline-panel")).toBeNull();

  // Completing boot unmounts cleanly
  await app.host.send("boot.setProgress", {
    ready: true,
    percent: 100,
    stageKey: "boot.stage.ready",
    error: null,
  });
  await app.wait(200);
  expect(app.layout("id:boot-splash-root")).toBeNull();
});

test("BootSplash theme palette resolver & zero-flash cold-start Storage pre-hydration", async () => {
  // 1) Pure BootSplash color resolver across natural Tri-Role light/dark, light-rail, and legacy fallback themes
  const forestLight = getThemePalette("light", "forest", "morning-gold", 6, {
    triRolePresetId: "forest",
    sidebarRailStyle: "dark",
  });
  const splashForestLight = resolveBootSplashThemeColors(forestLight);
  expect(splashForestLight.backdropBg.toLowerCase()).toBe("#3b564d");
  expect(splashForestLight.logoInk.toLowerCase()).toBe("#f5f8f7");
  expect(splashForestLight.progressFill.toLowerCase()).toBe("#c89b2b");

  const forestLightRail = getThemePalette("light", "forest", "morning-gold", 6, {
    triRolePresetId: "forest",
    sidebarRailStyle: "light",
  });
  const splashForestLightRail = resolveBootSplashThemeColors(forestLightRail);
  expect(splashForestLightRail.backdropBg.toLowerCase()).toBe("#e3eae7");
  expect(splashForestLightRail.logoInk.toLowerCase()).toBe(forestLightRail.textPrimary.toLowerCase());

  const oceanDark = getThemePalette("dark", "ocean", "coral-orange", 6, {
    triRolePresetId: "ocean",
    sidebarRailStyle: "dark",
  });
  const splashOceanDark = resolveBootSplashThemeColors(oceanDark);
  expect(splashOceanDark.backdropBg.toLowerCase()).toBe("#16212c");
  expect(splashOceanDark.progressFill.toLowerCase()).toBe("#e67d55");

  // Legacy removed built-in IDs ("rose-pine") migrate smoothly to Forest without errors
  const migratedLight = getThemePalette("light", "rose-pine", "rose", 8, { sidebarRailStyle: "light" });
  const splashMigrated = resolveBootSplashThemeColors(migratedLight);
  expect(migratedLight.triRolePresetId).toBe("forest");
  expect(splashMigrated.backdropBg.toLowerCase()).toBe(migratedLight.bgBase.toLowerCase());
  expect(splashMigrated.logoInk.toLowerCase()).toBe(migratedLight.textPrimary.toLowerCase());
  expect(splashMigrated.progressFill.toLowerCase()).toBe(migratedLight.accentBar.toLowerCase());

  // 2) Cold-start pre-hydration migrates legacy preset IDs BEFORE mount so frame 1 hits exact theme
  const parsedFallback = parseBootThemePrefs({
    [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "terracotta",
    [THEME_MODE_STORAGE_KEY]: "light",
  });
  expect(parsedFallback.triRolePreset).toBe("canyon");
  expect(parsedFallback.sidebarRailStyle).toBe("dark");

  // Legacy display names & old Nord/Catppuccin/Rose Pine migrate smoothly to canonical 8 themes
  expect(parseBootThemePrefs({ [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "evergreen" }).triRolePreset).toBe("forest");
  expect(parseBootThemePrefs({ [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "fjord" }).triRolePreset).toBe("ocean");
  expect(parseBootThemePrefs({ [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "sienna" }).triRolePreset).toBe("canyon");
  expect(parseBootThemePrefs({ [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "onyx" }).triRolePreset).toBe("stone");
  expect(parseBootThemePrefs({ [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "cove" }).triRolePreset).toBe("glacier");
  expect(
    parseBootThemePrefs({ [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "none", [THEME_SURFACE_STORAGE_KEY]: "nord" }).triRolePreset,
  ).toBe("forest");

  resetBootThemePrefsForTest();
  await Storage.setItem(THEME_MODE_STORAGE_KEY, "light");
  await Storage.setItem(THEME_TRI_ROLE_PRESET_STORAGE_KEY, "glacier");
  await Storage.setItem(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "true");
  await Storage.setItem(THEME_SIDEBAR_RAIL_STORAGE_KEY, "dark");
  await Storage.setItem(THEME_SURFACE_STORAGE_KEY, "glacier");
  await Storage.setItem(THEME_ACCENT_STORAGE_KEY, "morning-gold");
  await Storage.setItem(THEME_CORNER_RADIUS_STORAGE_KEY, "10");

  expect(isBootThemePrefsHydrated()).toBe(false);
  const preloaded = await preloadBootThemePrefs();
  expect(isBootThemePrefsHydrated()).toBe(true);
  expect(preloaded).toEqual({
    themeMode: "light",
    surfaceTheme: "glacier",
    accentTheme: "morning-gold",
    triRolePreset: "glacier",
    triRoleAccentOverride: true,
    sidebarRailStyle: "dark",
    cornerRadius: 10,
  });

  // Subsequent non-demo store gets the exact persisted theme SYNCHRONOUSLY on Frame 0 (zero flash)
  const fake = createFakeBootClient();
  const store = createAnnaStore({ client: fake.client, demoMode: false });
  expect(store.triRolePreset()).toBe("glacier");
  expect(store.triRoleAccentOverride()).toBe(true);
  expect(store.sidebarRailStyle()).toBe("dark");
  expect(store.surfaceTheme()).toBe("glacier");
  expect(store.accentTheme()).toBe("morning-gold");
  expect(store.cornerRadius()).toBe(10);
  expect(readCachedBootThemePrefs().themeMode).toBe("light");

  // Direct setter writes through to both cache & Storage
  persistBootThemeField(THEME_MODE_STORAGE_KEY, "dark");
  expect(readCachedBootThemePrefs().themeMode).toBe("dark");
  store.disposeConnection();

  // Clean up test keys from Storage
  for (const k of BOOT_THEME_STORAGE_KEYS) {
    await Storage.removeItem(k);
  }
  resetBootThemePrefsForTest();
});

test("BootSplash zero color jump across cold-start legacy migration, system.hello settings hydration, and daemon sync", async () => {
  const clearBootStorage = async () => {
    for (const k of BOOT_THEME_STORAGE_KEYS) {
      await Storage.removeItem(k);
    }
    resetBootThemePrefsForTest();
  };

  // Pure unsynced legacy preset detection matrix
  expect(
    detectUnsyncedLegacyTriRolePreset({
      [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "fjord",
      [THEME_SURFACE_STORAGE_KEY]: "nord",
    }),
  ).toBe(true);
  expect(
    detectUnsyncedLegacyTriRolePreset({
      [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "evergreen",
    }),
  ).toBe(true);
  expect(
    detectUnsyncedLegacyTriRolePreset({
      [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "ocean",
      [THEME_SURFACE_STORAGE_KEY]: "ocean",
    }),
  ).toBe(false);
  expect(
    detectUnsyncedLegacyTriRolePreset({
      [THEME_TRI_ROLE_PRESET_STORAGE_KEY]: "none",
      [THEME_SURFACE_STORAGE_KEY]: "my-custom",
    }),
  ).toBe(false);

  // 1) Pre-C-079 upgrade case: desktop Storage held legacy `fjord` while annad SQLite still had
  // stale `nord` (never synced by pre-C-079 setTriRolePreset). BootSplash MUST render Ocean on
  // Frame 0, stay Ocean with ZERO color jump when system.hello arrives, and sync Ocean to annad.
  await clearBootStorage();
  await Storage.setItem(THEME_MODE_STORAGE_KEY, "light");
  await Storage.setItem(THEME_TRI_ROLE_PRESET_STORAGE_KEY, "fjord");
  await Storage.setItem(THEME_SURFACE_STORAGE_KEY, "nord");
  await Storage.setItem(THEME_ACCENT_STORAGE_KEY, "frost");
  await Storage.setItem(THEME_SIDEBAR_RAIL_STORAGE_KEY, "dark");

  await preloadBootThemePrefs();
  const fake1 = createFakeBootClient();
  const store1 = createAnnaStore({ client: fake1.client, demoMode: false, bootProvidersMaxWaitMs: 30 });

  const frame0Mode = readCachedBootThemePrefs().themeMode;
  const resolveColorsFor = (store: ReturnType<typeof createAnnaStore>, mode: "light" | "dark") =>
    resolveBootSplashThemeColors(
      getThemePalette(mode, store.surfaceTheme(), store.accentTheme(), store.cornerRadius(), {
        triRolePresetId: store.triRolePreset(),
        sidebarRailStyle: store.sidebarRailStyle(),
        useCustomAccentOverride: store.triRoleAccentOverride(),
      }),
    );

  const frame0Colors = resolveColorsFor(store1, frame0Mode);
  expect(frame0Colors.backdropBg.toLowerCase()).toBe("#324354");
  expect(frame0Colors.progressFill.toLowerCase()).toBe("#d96b43");

  store1.connectDaemon();
  fake1.connectCalls[0]!.resolve("connected");
  await tick();
  fake1.findRpc("system.hello")[0]!.deferred.resolve({
    daemonVersion: "1.0.0",
    pid: 1234,
    port: 48219,
    instanceId: "inst-upgrade",
    currentSeqId: 10,
    syncMode: "full_snapshot",
    snapshot: {
      systemState: { breakerActive: false, annaCliDriver: "claude" },
      settings: {
        theme: "light",
        surfaceTheme: "nord",
        accentTheme: "frost",
        cornerRadius: 6,
        cornerStyle: "rounded",
      },
      recentAnnaMessages: [],
      projects: [],
      cliSupply: [],
    },
  });
  await tick();
  fake1.findRpc("chat.history")[0]!.deferred.resolve({ messages: [], hasMore: false });
  await tick(50);

  // Still exact Ocean palette after full boot — zero color jump!
  const postHelloColors = resolveColorsFor(store1, frame0Mode);
  expect(postHelloColors).toEqual(frame0Colors);
  expect(store1.triRolePreset()).toBe("ocean");
  expect(store1.surfaceTheme()).toBe("ocean");
  expect(store1.accentTheme()).toBe("ocean-blue");
  expect(
    fake1.sentRpcs.some(
      (r) => r.method === "settings.update" && r.params.surfaceTheme === "ocean",
    ),
  ).toBe(true);

  // Storage is now healed to canonical IDs
  expect(await Storage.getItem(THEME_TRI_ROLE_PRESET_STORAGE_KEY)).toBe("ocean");
  expect(await Storage.getItem(THEME_SURFACE_STORAGE_KEY)).toBe("ocean");
  expect(await Storage.getItem(THEME_ACCENT_STORAGE_KEY)).toBe("ocean-blue");
  store1.disposeConnection();

  // 2) Daemon-sourced theme update (e.g. fresh Storage / Mobile change) persists back into
  // bootThemePrefs so the very next cold start hits 100% identical colors on Frame 0 (zero jump).
  await clearBootStorage();
  await preloadBootThemePrefs();
  const fake2 = createFakeBootClient();
  const store2 = createAnnaStore({ client: fake2.client, demoMode: false, bootProvidersMaxWaitMs: 30 });
  store2.connectDaemon();
  fake2.connectCalls[0]!.resolve("connected");
  await tick();
  fake2.findRpc("system.hello")[0]!.deferred.resolve({
    daemonVersion: "1.0.0",
    pid: 1234,
    port: 48219,
    instanceId: "inst-sync",
    currentSeqId: 11,
    syncMode: "full_snapshot",
    snapshot: {
      systemState: { breakerActive: false, annaCliDriver: "claude" },
      settings: {
        theme: "dark",
        surfaceTheme: "twilight",
        accentTheme: "sunset-gold",
        cornerRadius: 10,
        cornerStyle: "rounded",
      },
      recentAnnaMessages: [],
      projects: [],
      cliSupply: [],
    },
  });
  await tick();
  expect(store2.triRolePreset()).toBe("twilight");
  expect(await Storage.getItem(THEME_TRI_ROLE_PRESET_STORAGE_KEY)).toBe("twilight");
  expect(await Storage.getItem(THEME_SURFACE_STORAGE_KEY)).toBe("twilight");
  expect(await Storage.getItem(THEME_ACCENT_STORAGE_KEY)).toBe("sunset-gold");
  expect(await Storage.getItem(THEME_CORNER_RADIUS_STORAGE_KEY)).toBe("10");
  expect(await Storage.getItem(THEME_CORNER_STYLE_STORAGE_KEY)).toBe("rounded");

  // Mid-session `settings.updated` (e.g. switched preset from Mobile while desktop had custom accent)
  store2.setAccentTheme("cobalt-blue");
  expect(store2.triRoleAccentOverride()).toBe(true);
  fake2.emitServerEvent({
    type: "settings.updated",
    payload: {
      settings: {
        surfaceTheme: "canyon",
        accentTheme: "cobalt-blue",
        cornerRadius: 4,
        cornerStyle: "rounded",
      },
    },
  });
  await tick();
  expect(store2.triRolePreset()).toBe("canyon");
  expect(store2.triRoleAccentOverride()).toBe(false);
  expect(await Storage.getItem(THEME_TRI_ROLE_PRESET_STORAGE_KEY)).toBe("canyon");
  expect(await Storage.getItem(THEME_SURFACE_STORAGE_KEY)).toBe("canyon");
  expect(await Storage.getItem(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY)).toBe("false");
  expect(await Storage.getItem(THEME_CORNER_RADIUS_STORAGE_KEY)).toBe("4");
  store2.disposeConnection();

  // Simulated cold restart after `settings.updated`: Frame 0 vs post-system.hello MUST be identical!
  resetBootThemePrefsForTest();
  await preloadBootThemePrefs();
  const fake3 = createFakeBootClient();
  const store3 = createAnnaStore({ client: fake3.client, demoMode: false, bootProvidersMaxWaitMs: 30 });
  const coldStartColors = resolveColorsFor(store3, readCachedBootThemePrefs().themeMode);
  expect(coldStartColors.backdropBg.toLowerCase()).toBe("#261c17");
  expect(coldStartColors.progressFill.toLowerCase()).toBe("#3aa0ab");

  store3.connectDaemon();
  fake3.connectCalls[0]!.resolve("connected");
  await tick();
  fake3.findRpc("system.hello")[0]!.deferred.resolve({
    daemonVersion: "1.0.0",
    pid: 1234,
    port: 48219,
    instanceId: "inst-cold",
    currentSeqId: 12,
    syncMode: "full_snapshot",
    snapshot: {
      systemState: { breakerActive: false, annaCliDriver: "claude" },
      settings: {
        theme: "dark",
        surfaceTheme: "canyon",
        accentTheme: "cobalt-blue",
        cornerRadius: 4,
        cornerStyle: "rounded",
      },
      recentAnnaMessages: [],
      projects: [],
      cliSupply: [],
    },
  });
  await tick();
  fake3.findRpc("chat.history")[0]!.deferred.resolve({ messages: [], hasMore: false });
  await tick(50);

  expect(store3.bootProgress().ready).toBe(true);
  expect(resolveColorsFor(store3, readCachedBootThemePrefs().themeMode)).toEqual(coldStartColors);
  store3.disposeConnection();

  // 3) Exhaustive parity check across all 8 canonical themes × light/dark modes
  for (const preset of BUILTIN_TRI_ROLE_PRESETS) {
    for (const mode of ["light", "dark"] as const) {
      await clearBootStorage();
      await Storage.setItem(THEME_MODE_STORAGE_KEY, mode);
      await Storage.setItem(THEME_TRI_ROLE_PRESET_STORAGE_KEY, preset.id);
      await Storage.setItem(THEME_SURFACE_STORAGE_KEY, preset.id);
      await Storage.setItem(THEME_SIDEBAR_RAIL_STORAGE_KEY, "dark");
      await preloadBootThemePrefs();
      const cached = readCachedBootThemePrefs();
      const bootPal = getThemePalette(cached.themeMode, cached.surfaceTheme, cached.accentTheme, cached.cornerRadius, {
        triRolePresetId: cached.triRolePreset,
        sidebarRailStyle: cached.sidebarRailStyle,
        useCustomAccentOverride: cached.triRoleAccentOverride,
      });
      const livePal = getThemePalette(mode, preset.id, cached.accentTheme, cached.cornerRadius, {
        triRolePresetId: preset.id,
        sidebarRailStyle: "dark",
        useCustomAccentOverride: false,
      });
      expect(resolveBootSplashThemeColors(bootPal)).toEqual(resolveBootSplashThemeColors(livePal));
    }
  }

  await clearBootStorage();
});

test("C-115 Cold-start zero-flash custom external JSON theme — 0ms Frame 0 exact render, disk-edit smooth refresh, and deleted/corrupted safe fallback", async () => {
  const clearAllBootStorage = async () => {
    for (const k of BOOT_THEME_STORAGE_KEYS) {
      await Storage.removeItem(k);
    }
    resetBootThemePrefsForTest();
  };

  const makeCustomCatalog = (tokyoBgBase: string, revision: number) => {
    const parsed = parseThemeTokenFile(
      JSON.stringify({
        $schema: THEME_SURFACE_SCHEMA_URI,
        version: 1,
        id: "tokyo-night",
        name: "Tokyo Night",
        names: { zh: "东京夜色", ja: "東京ナイト" },
        extends: "stone",
        dark: {
          bgBase: tokyoBgBase,
          bgSidebar: "#16161E",
          bgFloatingPane: "#24283B",
          textPrimary: "#C0CAF5",
        },
        light: {
          bgBase: "#D5D6DB",
          bgSidebar: "#CBCCD2",
          bgFloatingPane: "#E1E2E7",
          textPrimary: "#343B58",
        },
      }),
      "tokyo-night.json",
      "C:/Users/dev/.anna/themes/tokyo-night.json",
    );
    if (!parsed.ok || parsed.kind !== "surface") throw new Error("expected valid custom theme");
    return mergeThemeCatalog({
      themesDir: "C:/Users/dev/.anna/themes",
      externalSurfaces: [parsed.theme],
      externalAccents: [],
      errors: [],
      revision,
    });
  };

  const resolvePaletteFor = (store: ReturnType<typeof createAnnaStore>, mode: "dark" | "light") =>
    getThemePalette(mode, store.surfaceTheme(), store.accentTheme(), store.cornerRadius(), {
      triRolePresetId: store.triRolePreset(),
      sidebarRailStyle: store.sidebarRailStyle(),
      useCustomAccentOverride: store.triRoleAccentOverride(),
    });

  // --- Scenario 1: Session 1 activates custom theme "tokyo-night" and exits; cold restart hits exact #1A1B26 at 0ms Frame 0 ---
  await clearAllBootStorage();
  await preloadBootThemePrefs();
  const fake1 = createFakeBootClient();
  const store1 = createAnnaStore({ client: fake1.client, demoMode: false, bootProvidersMaxWaitMs: 30 });
  store1.connectDaemon();
  fake1.connectCalls[0]!.resolve("connected");
  await tick();
  fake1.findRpc("system.hello")[0]!.deferred.resolve({
    daemonVersion: "1.0.0",
    pid: 1234,
    port: 48219,
    instanceId: "inst-custom-1",
    currentSeqId: 1,
    syncMode: "full_snapshot",
    snapshot: {
      systemState: { breakerActive: false, annaCliDriver: "antigravity" },
      settings: { theme: "dark", surfaceTheme: "forest", accentTheme: "morning-gold", cornerRadius: 6 },
      recentAnnaMessages: [],
      projects: [],
      cliSupply: [],
    },
  });
  await tick();
  fake1.findRpc("theme.list")[0]!.deferred.resolve(makeCustomCatalog("#1A1B26", 1));
  await tick();
  store1.setSurfaceTheme("tokyo-night");
  expect(store1.surfaceTheme()).toBe("tokyo-night");
  expect(store1.triRolePreset()).toBeNull();
  expect(resolvePaletteFor(store1, "dark").bgBase).toBe("#1A1B26");
  store1.disposeConnection();

  // Cold restart: wipe all in-memory theme/catalog signals (only native Storage survives)
  resetBootThemePrefsForTest();
  await preloadBootThemePrefs();
  const fake2 = createFakeBootClient();
  const store2 = createAnnaStore({ client: fake2.client, demoMode: false, bootProvidersMaxWaitMs: 30 });

  // Frame 0 (0ms, BEFORE connectDaemon / system.hello / theme.list): exact custom theme rendered, ZERO Forest flash!
  const frame0Pal = resolvePaletteFor(store2, "dark");
  const frame0Splash = resolveBootSplashThemeColors(frame0Pal);
  expect(store2.surfaceTheme()).toBe("tokyo-night");
  expect(store2.triRolePreset()).toBeNull();
  expect(frame0Pal.surfaceId).toBe("tokyo-night");
  expect(frame0Pal.bgBase).toBe("#1A1B26");
  expect(frame0Pal.sidebarBg).toBe("#16161E");

  // Connect to daemon & receive unchanged catalog -> Frame 0 === post-connect (0 flash / 0 jump)
  store2.connectDaemon();
  fake2.connectCalls[0]!.resolve("connected");
  await tick();
  fake2.findRpc("system.hello")[0]!.deferred.resolve({
    daemonVersion: "1.0.0",
    pid: 1234,
    port: 48219,
    instanceId: "inst-custom-2",
    currentSeqId: 2,
    syncMode: "full_snapshot",
    snapshot: {
      systemState: { breakerActive: false, annaCliDriver: "antigravity" },
      settings: { theme: "dark", surfaceTheme: "tokyo-night", accentTheme: "morning-gold", cornerRadius: 6 },
      recentAnnaMessages: [],
      projects: [],
      cliSupply: [],
    },
  });
  await tick();
  fake2.findRpc("theme.list")[0]!.deferred.resolve(makeCustomCatalog("#1A1B26", 2));
  await tick();
  expect(resolvePaletteFor(store2, "dark").bgBase).toBe("#1A1B26");
  expect(resolveBootSplashThemeColors(resolvePaletteFor(store2, "dark"))).toEqual(frame0Splash);
  store2.disposeConnection();

  // --- Scenario 2: Disk JSON edited while closed -> smoothly refreshes on connect and caches new color ---
  resetBootThemePrefsForTest();
  await preloadBootThemePrefs();
  const fake3 = createFakeBootClient();
  const store3 = createAnnaStore({ client: fake3.client, demoMode: false, bootProvidersMaxWaitMs: 30 });
  expect(resolvePaletteFor(store3, "dark").bgBase).toBe("#1A1B26");
  store3.connectDaemon();
  fake3.connectCalls[0]!.resolve("connected");
  await tick();
  fake3.findRpc("system.hello")[0]!.deferred.resolve({
    daemonVersion: "1.0.0",
    pid: 1234,
    port: 48219,
    instanceId: "inst-custom-3",
    currentSeqId: 3,
    syncMode: "full_snapshot",
    snapshot: {
      systemState: { breakerActive: false, annaCliDriver: "antigravity" },
      settings: { theme: "dark", surfaceTheme: "tokyo-night", accentTheme: "morning-gold", cornerRadius: 6 },
      recentAnnaMessages: [],
      projects: [],
      cliSupply: [],
    },
  });
  await tick();
  fake3.findRpc("theme.list")[0]!.deferred.resolve(makeCustomCatalog("#202438", 3));
  await tick();
  expect(resolvePaletteFor(store3, "dark").bgBase).toBe("#202438");
  store3.disposeConnection();

  // Next restart picks up #202438 immediately on Frame 0!
  resetBootThemePrefsForTest();
  await preloadBootThemePrefs();
  const fake4 = createFakeBootClient();
  const store4 = createAnnaStore({ client: fake4.client, demoMode: false, bootProvidersMaxWaitMs: 30 });
  expect(resolvePaletteFor(store4, "dark").bgBase).toBe("#202438");

  // --- Scenario 3: Custom theme JSON deleted or corrupted on disk -> safe fallback to built-in Forest ---
  store4.connectDaemon();
  fake4.connectCalls[0]!.resolve("connected");
  await tick();
  fake4.findRpc("system.hello")[0]!.deferred.resolve({
    daemonVersion: "1.0.0",
    pid: 1234,
    port: 48219,
    instanceId: "inst-custom-4",
    currentSeqId: 4,
    syncMode: "full_snapshot",
    snapshot: {
      systemState: { breakerActive: false, annaCliDriver: "antigravity" },
      settings: { theme: "dark", surfaceTheme: "tokyo-night", accentTheme: "morning-gold", cornerRadius: 6 },
      recentAnnaMessages: [],
      projects: [],
      cliSupply: [],
    },
  });
  await tick();
  const brokenCatalog = mergeThemeCatalog({
    themesDir: "C:/Users/dev/.anna/themes",
    externalSurfaces: [],
    externalAccents: [],
    errors: [
      {
        fileName: "tokyo-night.json",
        filePath: "C:/Users/dev/.anna/themes/tokyo-night.json",
        message: "Invalid JSON: Unexpected end of input",
      },
    ],
    revision: 4,
  });
  fake4.findRpc("theme.list")[0]!.deferred.resolve(brokenCatalog);
  await tick();
  expect(store4.triRolePreset()).toBe("stone");
  expect(store4.surfaceTheme()).toBe("stone");
  expect(resolvePaletteFor(store4, "dark").surfaceId).toBe("stone");
  expect(themeLoadErrors().length).toBe(1);
  expect(await Storage.getItem(THEME_SURFACE_STORAGE_KEY)).toBe("stone");
  expect(await Storage.getItem(THEME_TRI_ROLE_PRESET_STORAGE_KEY)).toBe("stone");
  expect(await Storage.getItem(THEME_CATALOG_STORAGE_KEY)).toBe("");
  store4.disposeConnection();

  // --- Scenario 4: Overridden built-in theme (forest.json edited) -> 0ms Frame 0 hits override, plus corrupted Storage cache self-heals ---
  const parsedForestOverride = parseThemeTokenFile(
    JSON.stringify({
      $schema: THEME_SURFACE_SCHEMA_URI,
      version: 1,
      id: "forest",
      name: "Forest",
      dark: { bgBase: "#1B2230" },
    }),
    "forest.json",
    "C:/Users/dev/.anna/themes/forest.json",
  );
  expect(parsedForestOverride.ok && parsedForestOverride.kind === "surface").toBe(true);
  if (parsedForestOverride.ok && parsedForestOverride.kind === "surface") {
    const overrideCatalog = mergeThemeCatalog({
      themesDir: "C:/Users/dev/.anna/themes",
      externalSurfaces: [parsedForestOverride.theme],
      externalAccents: [],
      errors: [],
      revision: 5,
    });
    const fake5 = createFakeBootClient();
    const store5 = createAnnaStore({ client: fake5.client, demoMode: false, bootProvidersMaxWaitMs: 30 });
    store5.connectDaemon();
    fake5.connectCalls[0]!.resolve("connected");
    await tick();
    fake5.findRpc("system.hello")[0]!.deferred.resolve({
      daemonVersion: "1.0.0",
      pid: 1234,
      port: 48219,
      instanceId: "inst-override",
      currentSeqId: 5,
      syncMode: "full_snapshot",
      snapshot: {
        systemState: { breakerActive: false, annaCliDriver: "antigravity" },
        settings: { theme: "dark", surfaceTheme: "forest", accentTheme: "morning-gold", cornerRadius: 6 },
        recentAnnaMessages: [],
        projects: [],
        cliSupply: [],
      },
    });
    await tick();
    fake5.findRpc("theme.list")[0]!.deferred.resolve(overrideCatalog);
    await tick();
    expect(resolvePaletteFor(store5, "dark").bgBase).toBe("#1B2230");
    store5.disposeConnection();

    // Restart: Frame 0 renders overridden Forest (#1B2230) before daemon connects!
    resetBootThemePrefsForTest();
    await preloadBootThemePrefs();
    const fake6 = createFakeBootClient();
    const store6 = createAnnaStore({ client: fake6.client, demoMode: false, bootProvidersMaxWaitMs: 30 });
    expect(resolvePaletteFor(store6, "dark").bgBase).toBe("#1B2230");
    store6.disposeConnection();
  }

  // Corrupted Storage cache string never crashes and self-heals to ""
  await clearAllBootStorage();
  await Storage.setItem(THEME_CATALOG_STORAGE_KEY, "{ truncated json !!!");
  await preloadBootThemePrefs();
  expect(await Storage.getItem(THEME_CATALOG_STORAGE_KEY)).toBe("");
  expect(getThemePalette("dark", "forest", "morning-gold", 6).surfaceId).toBe("forest");

  await clearAllBootStorage();
});

test("C-286: monotonic boot progress blocks 14% offline -> 12% connecting flicker & preloadBootThemePrefs hydrates anna.locale before Frame 0", async () => {
  // 1. Pure monotonic guard invariants
  const atOffline = {
    ready: false,
    percent: 14,
    stageKey: "boot.stage.offline" as const,
    detail: "ws://127.0.0.1:48219/ws",
    error: "ECONNREFUSED",
  };
  // Background auto-reconnect trying to set 12% connecting must be suppressed completely
  expect(
    resolveMonotonicBootProgress(atOffline, {
      percent: 12,
      stageKey: "boot.stage.connecting",
      detail: "ws://127.0.0.1:48219/ws",
      error: null,
    }),
  ).toBeNull();
  // Explicit user retry switches stageKey to connecting & clears error, while keeping percent >= 14
  const manualRetry = resolveMonotonicBootProgress(atOffline, {
    percent: 12,
    stageKey: "boot.stage.connecting",
    detail: "ws://127.0.0.1:48219/ws",
    error: null,
    allowStageReset: true,
  });
  expect(manualRetry?.stageKey).toBe("boot.stage.connecting");
  expect(manualRetry?.percent).toBe(14);
  expect(manualRetry?.error).toBeNull();

  // 2. End-to-end auto-reconnect during cold start never bounces 14% offline -> 12% connecting
  const fake = createFakeBootClient();
  const store = createAnnaStore({
    client: fake.client,
    demoMode: false,
    reconnectBaseDelayMs: 20,
    bootProvidersMaxWaitMs: 0,
  });
  try {
    store.connectDaemon();
    expect(store.bootProgress().percent).toBe(12);
    expect(store.bootProgress().stageKey).toBe("boot.stage.connecting");

    fake.setLastError("ECONNREFUSED 127.0.0.1:48219");
    fake.connectCalls[0]!.resolve("mock");
    await tick(10);
    expect(store.bootProgress().percent).toBe(14);
    expect(store.bootProgress().stageKey).toBe("boot.stage.offline");

    // Auto-reconnect fires 2nd connectDaemon() -> must stay at 14% offline without flashing back to 12% connecting
    await tick(35);
    expect(fake.connectCalls.length).toBeGreaterThanOrEqual(2);
    expect(store.bootProgress().percent).toBe(14);
    expect(store.bootProgress().stageKey).toBe("boot.stage.offline");

    // When 2nd attempt succeeds, progress smoothly advances forward 14% -> 34% handshake -> 100% ready
    fake.connectCalls[fake.connectCalls.length - 1]!.resolve("connected");
    await tick(10);
    expect(store.bootProgress().percent).toBe(34);
    expect(store.bootProgress().stageKey).toBe("boot.stage.handshake");
  } finally {
    store.disposeConnection();
  }

  // 3. Preload anna.locale before Window/Store creation -> Frame 0 immediately uses persisted locale (0ms)
  for (const k of BOOT_THEME_STORAGE_KEYS) {
    try {
      await Storage.removeItem(k);
    } catch {
      // ignore
    }
  }
  resetBootThemePrefsForTest();
  await Storage.setItem(LOCALE_STORAGE_KEY, "zh");
  await preloadBootThemePrefs();
  expect(readCachedBootLocale()).toBe("zh");

  const fakeLoc = createFakeBootClient();
  const locStore = createAnnaStore({ client: fakeLoc.client, demoMode: false, bootProvidersMaxWaitMs: 0 });
  try {
    // Synchronous Frame-0 read (no tick/setTimeout needed!)
    expect(locStore.locale()).toBe("zh");
  } finally {
    locStore.disposeConnection();
    for (const k of BOOT_THEME_STORAGE_KEYS) {
      try {
        await Storage.removeItem(k);
      } catch {
        // ignore
      }
    }
    resetBootThemePrefsForTest();
  }
});
