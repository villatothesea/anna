import { expect, open, test } from "nsh/test";
import { BUILTIN_ACCENT_THEMES, BUILTIN_TRI_ROLE_PRESETS } from "../theme/nord";
import { createAnnaStore, isAnnaDevMode, isAnnaShowcaseMode } from "./annaClient";
import {
  SHOWCASE_AGENT_IDS,
  SHOWCASE_PROJECT_IDS,
  createShowcaseDataset,
  createShowcaseMockTransport,
} from "./showcaseMock";

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test("isAnnaShowcaseMode detects env flag and isolated showcase dataDir while suppressing DEV badge", () => {
  expect(isAnnaShowcaseMode({ env: {} })).toBe(false);
  expect(isAnnaShowcaseMode({ dataDir: "C:\\Temp\\anna-showcase-abc\\ui-data", env: {} })).toBe(true);
  expect(isAnnaShowcaseMode({ dataDir: "C:\\Users\\demo\\io.anna.desktop.showcase", env: {} })).toBe(true);
  expect(isAnnaDevMode({ dataDir: "C:\\Temp\\anna-showcase-abc\\ui-data", env: { ANNA_DEV_MODE: "1" } })).toBe(false);

  expect(isAnnaShowcaseMode({ env: { ANNA_SHOWCASE: "1" } })).toBe(true);
  expect(isAnnaShowcaseMode({ env: { ANNA_SHOWCASE: "true" } })).toBe(true);
  expect(isAnnaDevMode({ env: { ANNA_SHOWCASE: "1", ANNA_DEV_MODE: "1" } })).toBe(false);
});

test("ANNA_SHOWCASE=1 hydrates all 6 projects, sessions, Briefing V2, deliverables, diffs, calendar, and quota with zero real network/daemon calls", async () => {
  const g = globalThis as unknown as { WebSocket?: unknown; fetch?: unknown };
  const origWs = g.WebSocket;
  const origFetch = g.fetch;
  let wsAttempted = 0;
  let fetchAttempted = 0;
  let spawnAttempted = 0;
  let probeAttempted = 0;

  g.WebSocket = class BlockedWs {
    constructor() {
      wsAttempted += 1;
      throw new Error("Real WebSocket must never be constructed in showcase mode");
    }
  };
  g.fetch = () => {
    fetchAttempted += 1;
    return Promise.reject(new Error("Real fetch must never be called in showcase mode"));
  };

  const store = createAnnaStore({
    showcaseMode: true,
    ensureDaemonRunning: () => {
      spawnAttempted += 1;
      return false;
    },
    probeDaemonHealth: async () => {
      probeAttempted += 1;
      return false;
    },
  });

  try {
    expect(store.isShowcaseMode).toBe(true);
    expect(store.isDevMode()).toBe(false);

    const connected = await store.connectDaemon();
    expect(connected).toBe(true);
    expect(store.connectionState()).toBe("connected");
    expect(store.bootProgress().ready).toBe(true);
    expect(store.surfaceTheme()).toBe("ocean");
    expect(store.triRolePreset()).toBe("ocean");

    // 1. All 6 curated zero-privacy projects with bespoke SVG data-URI logos
    const projects = store.projects();
    expect(projects.length).toBe(6);
    expect(projects.map((p) => p.name)).toEqual([
      "Nebula Engine",
      "Orbit Cloud",
      "Kite Studio",
      "Pulse Mobile",
      "Atlas Docs",
      "Craft Notes",
    ]);
    for (const p of projects) {
      expect(p.logoUrl?.startsWith("data:image/svg+xml;base64,")).toBe(true);
    }

    const nebula = projects.find((p) => p.id === SHOWCASE_PROJECT_IDS.nebula)!;
    expect(nebula.agents.map((a) => a.status)).toEqual(["running", "review"]);
    const orbit = projects.find((p) => p.id === SHOWCASE_PROJECT_IDS.orbit)!;
    expect(orbit.agents[0]?.status).toBe("running");
    const kite = projects.find((p) => p.id === SHOWCASE_PROJECT_IDS.kite)!;
    expect(kite.agents[0]?.status).toBe("waiting");
    expect(kite.releaseSync?.channels.filter((c) => c.state === "behind").length).toBe(2);
    const pulse = projects.find((p) => p.id === SHOWCASE_PROJECT_IDS.pulse)!;
    expect(pulse.releaseSync?.channels.filter((c) => c.state === "behind").length).toBe(2);
    const atlas = projects.find((p) => p.id === SHOWCASE_PROJECT_IDS.atlas)!;
    expect(atlas.releaseSync?.channels.every((c) => c.state === "synced")).toBe(true);
    const craft = projects.find((p) => p.id === SHOWCASE_PROJECT_IDS.craft)!;
    expect(craft.botKind).toBe("daily");

    // 2. Global ANNA session (5 turns including Auto-Wake bar + tool traces) & pending Decision Card
    const annaMsgs = store.globalState().messages;
    expect(annaMsgs.length).toBeGreaterThanOrEqual(5);
    expect(annaMsgs.some((m) => m.routedFrom === "subagent_autowake")).toBe(true);
    expect(annaMsgs.some((m) => (m.trace?.length ?? 0) > 0)).toBe(true);
    expect(orbit.messages.some((m) => m.kind === "decision" && m.card?.status === "pending")).toBe(true);

    // Worker history loads smoothly via ShowcaseMockTransport
    store.selectSubAgent(SHOWCASE_PROJECT_IDS.nebula, SHOWCASE_AGENT_IDS.nebulaGpu);
    await tick(30);
    const refreshedNebula = store.projects().find((p) => p.id === SHOWCASE_PROJECT_IDS.nebula)!;
    expect(refreshedNebula.agents[0]!.directMessages.length).toBeGreaterThanOrEqual(4);

    // 3. Briefing V2: 3 pending deliverables, 3 active cards with checklists, 2 pending-release projects, historical archive
    const pendingDelivs = store.deliverables().filter((d) => d.status === "pending");
    expect(pendingDelivs.length).toBe(3);
    const openedDoc = await store.openDeliverable(pendingDelivs[0]!);
    expect(openedDoc).toBe(true);
    expect(store.rightView().kind).toBe("md");

    const activeCards = store.taskCards().filter((c) => c.status === "running" || c.status === "review");
    expect(activeCards.length).toBe(3);
    expect(activeCards.every((c) => c.items.length >= 3)).toBe(true);

    const archivedReleases = store.releases().filter((r) => r.status === "released" && r.archivedAt !== null);
    expect(archivedReleases.length).toBeGreaterThanOrEqual(5);

    // Release preview & in-memory settlement work without touching disk/network
    const preview = await store.previewProjectRelease(SHOWCASE_PROJECT_IDS.pulse, undefined, "ios");
    expect(preview?.canRelease).toBe(true);
    expect(preview?.cards.length).toBe(2);

    // 4. Diff review RPC returns real multi-file patches AND structured hunks for every showcase worker
    const diffRes = await store.client.callRpc<{
      files: Array<{
        filePath: string;
        add: number;
        del: number;
        hunks: Array<{
          header: string;
          oldStart: number;
          oldLines: number;
          newStart: number;
          newLines: number;
          lines: Array<{
            lineIndex: number;
            oldLine: number | null;
            newLine: number | null;
            type: "add" | "del" | "ctx";
            content: string;
            annotations: Array<{ id: string }>;
          }>;
        }>;
      }>;
      rawPatch: string;
    }>("worktree.diff", { subAgentId: SHOWCASE_AGENT_IDS.nebulaGpu });
    expect(diffRes.files.length).toBeGreaterThanOrEqual(2);
    expect(diffRes.rawPatch).toContain("emit_coalesced_barriers");
    for (const file of diffRes.files) {
      expect(file.hunks.length).toBeGreaterThanOrEqual(1);
      const hunk = file.hunks[0]!;
      expect(hunk.header).toContain(`-${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines}`);
      expect(hunk.lines.some((l) => l.type === "add")).toBe(true);
      expect(hunk.lines.some((l) => l.type === "del")).toBe(true);
      const countedOld = hunk.lines.filter((l) => l.type !== "add").length;
      const countedNew = hunk.lines.filter((l) => l.type !== "del").length;
      expect(hunk.oldLines).toBe(countedOld);
      expect(hunk.newLines).toBe(countedNew);
    }
    expect(
      diffRes.files[0]!.hunks[0]!.lines.some((l) => l.annotations.some((a) => a.id === "ann-nebula-1")),
    ).toBe(true);

    // 5. Calendar populated across current month with all 8 palette colors
    const events = store.calendarEvents();
    expect(events.length).toBeGreaterThanOrEqual(14);
    const distinctColors = new Set(events.map((e) => e.color).filter(Boolean));
    expect(distinctColors.size).toBe(8);

    // 6. All 4 CLI providers installed & enabled with complete models, accounts, and 3-CLI quota
    const providers = store.settings().providers;
    expect(providers.map((p) => p.id)).toEqual(["antigravity", "claude", "codex", "opencode"]);
    for (const p of providers) {
      expect(p.healthy).toBe(true);
      expect(p.enabled).toBe(true);
      expect(p.models.length).toBeGreaterThanOrEqual(3);
      expect(p.accounts.some((a) => a.active)).toBe(true);
    }
    expect(store.enabledProviders().map((p) => p.id)).toEqual([
      "antigravity",
      "claude",
      "codex",
      "opencode",
    ]);

    const claudeProv = store.providerById("claude");
    expect(claudeProv.version).toBe("v2.1.12");
    expect(claudeProv.binaryPath).toBe("C:\\Users\\studio\\.local\\bin\\claude.exe");
    expect(claudeProv.models.map((m) => m.id)).toEqual([
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-haiku-4-5",
    ]);
    expect(claudeProv.accounts[0]?.plan).toBe("Claude Max");

    const opencodeProv = store.providerById("opencode");
    expect(opencodeProv.models.map((m) => m.id)).toEqual([
      "deepseek-r2",
      "qwen3-coder",
      "glm-4.7",
      "kimi-k2.5",
    ]);
    expect(opencodeProv.accounts[0]?.plan).toBe("OpenCode ACP");

    // Quota populated with Antigravity (Gemini 4 Neon 78% 5h + Gemini 4 Flash 96% weekly), Claude Code (5h 74% / Weekly 81%), & Codex (92%)
    const usage = store.localUsage();
    expect(usage.antigravity?.available).toBe(true);
    expect(usage.antigravity?.buckets?.map((b) => [b.id, b.window])).toEqual([
      ["gemini-4-neon", "5h"],
      ["gemini-4-flash", "weekly"],
    ]);
    expect(usage.antigravity?.buckets?.find((b) => b.id === "gemini-4-neon")?.remainingPct).toBe(78);
    expect(usage.claude?.available).toBe(true);
    expect(usage.claude?.buckets?.find((b) => b.id === "claude-5h")?.remainingPct).toBe(74);
    expect(usage.claude?.buckets?.find((b) => b.id === "claude-weekly")?.remainingPct).toBe(81);
    expect(usage.codex?.available).toBe(true);
    expect(usage.codex?.buckets?.find((b) => b.id === "codex-5h")?.remainingPct).toBe(92);

    // Toggling provider enabled state persists across cli.list refresh and updates enabledProviders live
    store.updateProvider("claude", { enabled: false });
    expect(store.enabledProviders().map((p) => p.id)).toEqual(["antigravity", "codex", "opencode"]);
    store.refreshCliProviders();
    await tick(30);
    expect(store.providerById("claude").enabled).toBe(false);
    expect(store.enabledProviders().map((p) => p.id)).toEqual(["antigravity", "codex", "opencode"]);
    store.updateProvider("claude", { enabled: true });
    expect(store.enabledProviders().map((p) => p.id)).toEqual([
      "antigravity",
      "claude",
      "codex",
      "opencode",
    ]);

    // 7. Theme switching across all 8 natural themes, 16 rainbow accents, rail style, corner radius, & locale
    expect(BUILTIN_TRI_ROLE_PRESETS.length).toBe(8);
    expect(BUILTIN_ACCENT_THEMES.length).toBe(16);
    for (const preset of BUILTIN_TRI_ROLE_PRESETS) {
      store.setTriRolePreset(preset.id);
      expect(store.triRolePreset()).toBe(preset.id);
    }
    store.setAccentTheme(BUILTIN_ACCENT_THEMES[5]!.id);
    expect(store.accentTheme()).toBe(BUILTIN_ACCENT_THEMES[5]!.id);
    store.setSidebarRailStyle("light");
    expect(store.sidebarRailStyle()).toBe("light");
    store.setCornerRadius(10);
    expect(store.cornerRadius()).toBe(10);
    store.setLocale("en");
    expect(store.locale()).toBe("en");
    store.setLocale("zh");
    expect(store.locale()).toBe("zh");

    // Zero real network / daemon / Bun side effects
    expect(wsAttempted).toBe(0);
    expect(fetchAttempted).toBe(0);
    expect(spawnAttempted).toBe(0);
    expect(probeAttempted).toBe(0);
  } finally {
    store.disposeConnection();
    g.WebSocket = origWs;
    g.fetch = origFetch;
  }
});

test("WorkbenchShell renders showcaseMode headlessly with all 6 projects and Live status", async () => {
  const screen = await open("./showcaseMock.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  await tick(120);
  const allTexts = screen.texts();
  expect(allTexts).toContain("Nebula Engine");
  expect(allTexts).toContain("Orbit Cloud");
  expect(allTexts).toContain("Kite Studio");
  expect(allTexts).toContain("Pulse Mobile");
  expect(allTexts).toContain("Atlas Docs");
  expect(allTexts).toContain("Craft Notes");
  // Live badge visible & DEV badge absent
  expect(allTexts.some((txt: string) => txt.includes("Live"))).toBe(true);
  expect(allTexts).not.toContain("DEV");

  // 1. ModelPicker exposes all 4 CLIs immediately and allows switching to Claude Code & OpenCode models
  await screen.press("id:composer-model-picker-btn");
  await screen.waitFor("id:paseo-model-picker");
  expect(screen.layout("id:picker-provider-antigravity")).not.toBeNull();
  expect(screen.layout("id:picker-provider-claude")).not.toBeNull();
  expect(screen.layout("id:picker-provider-codex")).not.toBeNull();
  expect(screen.layout("id:picker-provider-opencode")).not.toBeNull();

  await screen.press("id:picker-provider-claude");
  await tick(30);
  expect(screen.texts()).toContain("Claude Opus 4.6");
  expect(screen.texts()).toContain("Claude Sonnet 4.6");
  expect(screen.texts()).toContain("Claude Haiku 4.5");

  await screen.press("id:picker-provider-opencode");
  await tick(30);
  expect(screen.texts()).toContain("DeepSeek R2");
  expect(screen.texts()).toContain("Qwen3 Coder");

  // Close ModelPicker
  await screen.press("id:composer-model-picker-btn");
  await screen.waitUntil(() => screen.layout("id:paseo-model-picker") === null);

  // 2. Quota popover renders Antigravity, Claude Code, and Codex quota bars simultaneously
  await screen.press("id:sidebar-quota-bar");
  await screen.waitFor("id:sidebar-quota-popover");
  expect(screen.layout("id:quota-detail-antigravity")).not.toBeNull();
  expect(screen.layout("id:quota-detail-claude")).not.toBeNull();
  expect(screen.layout("id:quota-detail-codex")).not.toBeNull();
  // Close quota popover
  await screen.press("id:sidebar-quota-bar");
  await screen.waitUntil(() => screen.layout("id:sidebar-quota-popover") === null);

  // 3. Disabling Claude Code in Settings -> Providers hides it live from Quota Popover & ModelPicker
  await screen.press("id:topbar-settings-btn");
  await screen.press("id:settings-tab-providers");
  await screen.waitFor("id:provider-card-claude");
  await screen.press("id:provider-toggle-claude-off");
  await tick(40);

  await screen.press("id:sidebar-quota-bar");
  await screen.waitFor("id:sidebar-quota-popover");
  expect(screen.layout("id:quota-detail-antigravity")).not.toBeNull();
  expect(screen.layout("id:quota-detail-claude")).toBeNull();
  expect(screen.layout("id:quota-detail-codex")).not.toBeNull();
  await screen.press("id:sidebar-quota-bar");
  await screen.waitUntil(() => screen.layout("id:sidebar-quota-popover") === null);

  // Close settings (back to chat) and verify ModelPicker omits Claude Code
  await screen.press("id:topbar-settings-btn");
  await screen.waitFor("id:composer-model-picker-btn");
  await screen.press("id:composer-model-picker-btn");
  await screen.waitFor("id:paseo-model-picker");
  expect(screen.layout("id:picker-provider-antigravity")).not.toBeNull();
  expect(screen.layout("id:picker-provider-claude")).toBeNull();
  expect(screen.layout("id:picker-provider-codex")).not.toBeNull();
  expect(screen.layout("id:picker-provider-opencode")).not.toBeNull();
  await screen.press("id:composer-model-picker-btn");
  await screen.waitUntil(() => screen.layout("id:paseo-model-picker") === null);

  // 4. Re-enabling Claude Code in Settings -> Providers restores it live in both Quota Popover & ModelPicker
  await screen.press("id:topbar-settings-btn");
  await screen.press("id:settings-tab-providers");
  await screen.waitFor("id:provider-card-claude");
  await screen.press("id:provider-toggle-claude-on");
  await tick(40);

  await screen.press("id:sidebar-quota-bar");
  await screen.waitFor("id:sidebar-quota-popover");
  expect(screen.layout("id:quota-detail-claude")).not.toBeNull();
  await screen.press("id:sidebar-quota-bar");
  await screen.waitUntil(() => screen.layout("id:sidebar-quota-popover") === null);

  await screen.press("id:topbar-settings-btn");
  await screen.waitFor("id:composer-model-picker-btn");
  await screen.press("id:composer-model-picker-btn");
  await screen.waitFor("id:paseo-model-picker");
  expect(screen.layout("id:picker-provider-claude")).not.toBeNull();
  await screen.press("id:composer-model-picker-btn");
  await screen.waitUntil(() => screen.layout("id:paseo-model-picker") === null);

  // 5. Opening Diff Review on GPU-OPT renders file tabs and non-blank DiffView with structured hunks & real code lines
  await screen.press(`id:subagent-${SHOWCASE_AGENT_IDS.nebulaGpu}`);
  await screen.waitFor("id:stage-agent-diff-btn");
  await screen.press("id:stage-agent-diff-btn");
  await screen.waitFor("id:native-diff-view");
  await tick(60);
  expect(screen.layout("id:diff-file-tab-0")).not.toBeNull();
  expect(screen.layout("id:diff-file-tab-1")).not.toBeNull();
  const diffBox = screen.layout("id:native-diff-view");
  expect(diffBox).not.toBeNull();
  expect(diffBox!.width).toBeGreaterThan(200);
  expect(diffBox!.height).toBeGreaterThan(150);
  const diffTexts = screen.texts().join("\n");
  expect(diffTexts).toContain("crates/nebula-render/src/frame_graph.rs");
  expect(diffTexts).toContain("emit_pass_barriers");
  expect(diffTexts).toContain("emit_coalesced_barriers");
  expect(diffTexts).toContain("cmd.pipeline_barriers(&batch)");

  // Switch to second file tab and verify WGSL diff lines render too
  await screen.press("id:diff-file-tab-1");
  await tick(60);
  const wgslTexts = screen.texts().join("\n");
  expect(wgslTexts).toContain("instanced_pbr.wgsl");
  expect(wgslTexts).toContain("material_lod");
});

test("createShowcaseDataset('en') has zero CJK leaks and showcase transport switches locale live", async () => {
  const enDataset = createShowcaseDataset(Date.now(), "en");
  const cjkRe = /[\u4e00-\u9fff]/;
  const leaks: string[] = [];

  const scan = (val: unknown, path: string) => {
    if (typeof val === "string") {
      if (cjkRe.test(val)) leaks.push(`${path}: ${val.slice(0, 80)}`);
      return;
    }
    if (Array.isArray(val)) {
      val.forEach((v, i) => scan(v, `${path}[${i}]`));
      return;
    }
    if (val && typeof val === "object") {
      for (const [k, v] of Object.entries(val)) {
        scan(v, `${path}.${k}`);
      }
    }
  };
  scan(enDataset, "enDataset");
  expect(leaks).toEqual([]);

  const transport = createShowcaseMockTransport({ locale: "zh" });
  await transport.connect(() => {});
  try {
    expect(transport.getLocale()).toBe("zh");
    const zhSnap = transport.getSnapshotForLocale("zh") as {
      botGroups: Array<{ name: string }>;
      roleGroups: Array<{ name: string }>;
    };
    expect(zhSnap.botGroups[0]?.name).toBe("核心引擎与基建");
    expect(zhSnap.roleGroups[0]?.name).toBe("编程");

    // Live locale switch via settings.update
    await transport.callRpc("settings.update", { locale: "en" });
    expect(transport.getLocale()).toBe("en");
    const enHello = await transport.callRpc<{
      snapshot: {
        botGroups: Array<{ name: string }>;
        roleGroups: Array<{ name: string }>;
        recentAnnaMessages: Array<{ contentMd: string }>;
      };
    }>("system.hello");
    expect(enHello.snapshot.botGroups[0]?.name).toBe("Core Engine & Infra");
    expect(enHello.snapshot.roleGroups[0]?.name).toBe("Engineering");
    expect(cjkRe.test(enHello.snapshot.recentAnnaMessages[0]?.contentMd ?? "")).toBe(false);
  } finally {
    transport.disconnect();
  }
});
