import { expect, open, test } from "nsh/test";
import { scanSourceTextForGuardrails } from "../../../../scripts/lib/desktop-perf-guardrails-core";

/*
 * C-050 · 「零砍动效」防回归门禁 (报告 docs/research/2026-12-17-anna-sidebar-fps-perf-audit.md §6 / §7.4)。
 * 全部跑在 `reducedMotion: false` + 确定性时钟下（旧门禁开 `reducedMotion: true` 会把 210ms 横滑折叠成
 * 1 次静态挂载，漏测滑行期 JS Commit）。只读 `app.workCounts()` 与 `anna.rpc` 记录，跨机器稳定。
 */

interface Sample {
  label: string;
  commits: number;
  ops: number;
  mountItems: number;
  layouts: number;
  textMeasures: number;
  rpcs: string[];
  /** JS commits strictly inside the glide (24ms..194ms after the press): native motion → 0. */
  midGlideCommits?: number;
  midGlideOps?: number;
  midGlideLayouts?: number;
  midGlideMountItems?: number;
  /** JS commits from the press through the glide's settle commit (≤ 240ms). */
  throughSettleCommits?: number;
}

type App = Awaited<ReturnType<typeof open>>;

function rpcCalls(app: App): string[] {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => String((p.data as { method?: string })?.method ?? ""));
}

async function measure(
  app: App,
  label: string,
  action: () => Promise<void>,
  settleMs: number,
  glide = false,
): Promise<Sample> {
  const before = app.workCounts();
  const rpcBefore = rpcCalls(app).length;
  let mid: Pick<
    Sample,
    "midGlideCommits" | "midGlideOps" | "midGlideLayouts" | "midGlideMountItems" | "throughSettleCommits"
  > = {};
  const clock = app.clock;
  if (glide && clock) {
    // Steps finish native animations at once on a running manual clock: hold it, then walk the
    // 210ms glide a display frame at a time. The switching commit (and instant RPC replies) land
    // in the first frames; the glide itself must then run with zero JS commits until it settles.
    clock.pause();
    await action();
    await clock.runFor(24);
    const g0 = app.workCounts();
    await clock.runFor(170);
    const g1 = app.workCounts();
    mid = {
      midGlideCommits: g1.commits - g0.commits,
      midGlideOps: g1.ops - g0.ops,
      midGlideLayouts: g1.layouts - g0.layouts,
      midGlideMountItems: g1.mountItems - g0.mountItems,
    };
    await clock.runFor(46);
    mid.throughSettleCommits = app.workCounts().commits - before.commits;
    await clock.runFor(Math.max(0, settleMs - 240));
    clock.resume();
    settleMs = 0;
  } else {
    await action();
  }
  if (settleMs > 0) await app.wait(settleMs);
  const after = app.workCounts();
  return {
    label,
    commits: after.commits - before.commits,
    ops: after.ops - before.ops,
    mountItems: after.mountItems - before.mountItems,
    layouts: after.layouts - before.layouts,
    textMeasures: after.textMeasures - before.textMeasures,
    rpcs: rpcCalls(app).slice(rpcBefore),
    ...mid,
  };
}

const GLIDE_SETTLE_MS = 400;

function traceEvent(i: number) {
  return {
    type: "chat.trace",
    seqId: 0,
    payload: {
      scope: { kind: "subagent", id: "sa-a", name: "FE-WORKER", projectId: "proj-alpha" },
      item: {
        id: `live-trace-${i}`,
        turnId: "turn-live",
        ts: 1797500000000 + i * 1000,
        kind: "tool",
        title: `Live tool step #${i}`,
        toolName: "read_file",
        args: `{"path":"src/live-${i}.ts"}`,
        status: "ok",
        durationMs: 40,
      },
    },
  };
}

test("C-050 · zero-cut motion gates: native glide commits, TTL unload, hidden-panel isolation", async () => {
  const app = await open("./tabAndSessionSwitchGates.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    reducedMotion: false,
    clock: {},
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });
  await app.wait(200);

  // G1 · 右栏页签横滑：滑行期 0 次 JS Commit，起止合计 ≤ 4（含 RPC 首包数据提交）；旧 JS rAF 每帧 1 次，210ms 内 13~16 次
  const glides: Sample[] = [];
  glides.push(await measure(app, "glide:overview->settings(cold)", () => app.press("id:topbar-settings-btn"), GLIDE_SETTLE_MS, true));
  glides.push(await measure(app, "glide:settings providers->orchestration(cold)", () => app.press("id:settings-tab-orchestration"), GLIDE_SETTLE_MS, true));
  glides.push(await measure(app, "glide:settings orchestration->providers(hot)", () => app.press("id:settings-tab-providers"), GLIDE_SETTLE_MS, true));
  glides.push(await measure(app, "glide:settings->overview", () => app.press("id:topbar-settings-btn"), GLIDE_SETTLE_MS, true));
  const auditCold = await measure(app, "glide:overview->audit300(cold)", () => app.press("id:topbar-audit-btn"), GLIDE_SETTLE_MS, true);
  glides.push(auditCold);
  // C-050 × C-051: the ledger asks for the columnar `view: "compact"` list (no args / result on the
  // wire); expanding a row fetches only that step by id (`audit.getDetail`) and shows its args.
  const rpcPosts = () =>
    app.host.posts().filter((p) => p.name === "anna.rpc").map((p) => p.data as { method?: string; params?: Record<string, unknown> });
  expect(rpcPosts().some((p) => p.method === "audit.list" && p.params?.view === "compact")).toBe(true);
  expect(app.texts().join("\n")).not.toContain("src/file-299.ts");
  await app.press("id:audit-row-toggle-aud-300");
  await app.wait(50);
  const detailCalls = rpcPosts().filter((p) => p.method === "audit.getDetail");
  expect(detailCalls.map((p) => p.params?.id)).toEqual(["aud-300"]);
  expect(detailCalls[0]!.params?.turnId).toBe("turn-75");
  expect(app.texts()).toContain('{"path":"src/file-299.ts"}');
  expect(app.texts()).toContain("Detail for event #300");
  await app.press("id:audit-row-toggle-aud-300");
  glides.push(await measure(app, "glide:audit->overview", () => app.press("id:topbar-audit-btn"), GLIDE_SETTLE_MS, true));
  glides.push(await measure(app, "glide:overview->files(cold)", () => app.press("id:topbar-filetree-btn"), GLIDE_SETTLE_MS, true));
  glides.push(await measure(app, "glide:files->overview", () => app.press("id:topbar-filetree-btn"), GLIDE_SETTLE_MS, true));
  glides.push(await measure(app, "glide:overview<->audit(hot-in)", () => app.press("id:topbar-audit-btn"), GLIDE_SETTLE_MS, true));
  glides.push(await measure(app, "glide:overview<->audit(hot-out)", () => app.press("id:topbar-audit-btn"), GLIDE_SETTLE_MS, true));

  // G3 · 低频面板（Settings/Audit/Files）滑出满 15s 后 TTL 卸载；随后 25 条 chat.trace 风暴不再唤醒隐藏面板
  await app.wait(16_000);
  const storm = await measure(
    app,
    "bg:25x_chat_trace(after audit visited, overview active)",
    async () => {
      for (let i = 0; i < 25; i++) await app.host.send("gate.event", traceEvent(i));
    },
    50,
  );

  // G2 · 跨项目热 Worker 切换：隐藏 FileTree 不得偷跑 fs.listDir / 重挂目录行
  await app.press("id:subagent-sa-a");
  await app.wait(300);
  const crossProject = await measure(app, "session:A->C(cross-project, Files visited)", () => app.press("id:subagent-sa-c"), 300);

  // G4 · TTL 卸载实证（隐藏视图 app.layout 查不到，故以行为判定）：滑出后 1s 内重进 Settings 是热切换
  // （几乎 0 挂载），滑出满 16s 后重进必须是冷重建（挂载数回到冷开量级）——即低频面板真的被卸载了。
  const reenter = async (label: string, idleMs: number): Promise<Sample> => {
    await app.press("id:topbar-settings-btn");
    await app.wait(400);
    await app.press("id:topbar-settings-btn");
    await app.wait(idleMs);
    const s = await measure(app, label, () => app.press("id:topbar-settings-btn"), 400);
    await app.press("id:topbar-settings-btn");
    await app.wait(400);
    return s;
  };
  const settingsHotReentry = await reenter("settings re-entry after 1s (kept)", 1_000);
  const settingsAfterTtl = await reenter("settings re-entry after 16s (TTL unloaded)", 16_000);

  // G5 · 浸泡：5 轮「概览 → 设置 → 审计 → 文件 → 概览 + 16s TTL」循环，每轮工作量不随轮次增长（无累积）。
  const soakCycles: { cycle: number; ops: number; mountItems: number; layouts: number }[] = [];
  for (let cycle = 1; cycle <= 5; cycle++) {
    const c0 = app.workCounts();
    for (const btn of ["topbar-settings-btn", "topbar-audit-btn", "topbar-filetree-btn", "topbar-filetree-btn"]) {
      await app.press(`id:${btn}`);
      await app.wait(300);
    }
    await app.wait(16_000);
    const c1 = app.workCounts();
    soakCycles.push({ cycle, ops: c1.ops - c0.ops, mountItems: c1.mountItems - c0.mountItems, layouts: c1.layouts - c0.layouts });
  }

  console.log(
    "C050_ZERO_CUT_GATES=" +
      JSON.stringify({
        glides,
        storm,
        crossProject,
        settingsHotReentry,
        settingsAfterTtl,
        soakCycles,
      }),
  );

  // Mid-glide the slots are native-motion bitmaps: 0 layouts, 0 mounts of slot content. The only JS
  // commit allowed is the shared AnnaSpinner a11y frame tick (every 1.38s, ≤ 24 ops, 0 layouts) of
  // spinners outside the gliding slot (left rail), which is independent of the glide.
  for (const s of glides) {
    expect(s.midGlideLayouts).toBe(0);
    expect(s.midGlideCommits ?? 99).toBeLessThanOrEqual(1);
    expect(s.midGlideOps ?? 99).toBeLessThanOrEqual(24);
    // Switch commit + settle commit (+ an instant RPC reply); a virtualized list may keep filling
    // its off-screen rows after the settle (Audit's ledger), never during the glide.
    expect(s.throughSettleCommits ?? 99).toBeLessThanOrEqual(4);
  }
  // Within the TTL Settings is still mounted (hot); past it, it was unmounted and is rebuilt.
  expect(settingsHotReentry.mountItems).toBeLessThanOrEqual(150);
  expect(settingsAfterTtl.mountItems).toBeGreaterThan(settingsHotReentry.mountItems * 4);
  // Cycle 5 does no more work than cycle 2 (+5%): nothing piles up across visits.
  expect(soakCycles[4]!.mountItems).toBeLessThanOrEqual(Math.ceil(soakCycles[1]!.mountItems * 1.05));
  expect(storm.ops).toBeLessThanOrEqual(30);
  expect(storm.layouts).toBe(0);
  expect(crossProject.rpcs.filter((m) => m.startsWith("fs.")).length).toBe(0);
}, 120_000);

test("C-054 · static 120FPS perf guardrail scanner catches new rAF, rounded overflow:hidden, and non-TTL keepAliveIds", () => {
  expect(
    scanSourceTextForGuardrails(
      "apps/desktop/src/components/Sample.tsx",
      `const frame = requestAnimationFrame(() => {});`,
    ).violations.map((v) => v.rule),
  ).toEqual(["no-new-raf"]);

  expect(
    scanSourceTextForGuardrails(
      "apps/desktop/src/components/Sample.tsx",
      `<View style={{ borderRadius: 6, overflow: "hidden" }} />`,
    ).violations.map((v) => v.rule),
  ).toEqual(["no-rounded-overflow-hidden"]);

  expect(
    scanSourceTextForGuardrails(
      "apps/desktop/src/components/RightPane.tsx",
      `createSlidingTabs({ keepAliveIds: ["overview", "settings"] })`,
    ).violations.map((v) => v.rule),
  ).toEqual(["no-new-permanent-keepalive"]);

  expect(
    scanSourceTextForGuardrails(
      "apps/desktop/src/components/RightPane.tsx",
      `createSlidingTabs({ keepAliveIds: ["overview"] })`,
    ).violations,
  ).toEqual([]);
});

test("C-108 · SegmentedControl click switch preserves zero mid-glide commits, zero width jitter, and zero PushLayer", async () => {
  const app = await open("./slidingTabsFlicker.fixture.tsx", {
    width: 640,
    height: 480,
    platform: "windows",
    reducedMotion: false,
    clock: {},
  });
  const clock = app.clock!;
  const wA0 = app.layout("id:seg-opt-a")!.width;
  const wB0 = app.layout("id:seg-opt-b")!.width;

  clock.pause();
  const c0 = app.workCounts();
  await app.press("id:seg-opt-b");
  const cLaunch = app.workCounts();
  await clock.runFor(90);
  const cMid = app.workCounts();
  await clock.runFor(60);
  const cEnd = app.workCounts();
  clock.resume();

  // Strictly 2 commits (pill in + pill out), 0 mid-glide commits/layouts, 0 width drift.
  expect(cLaunch.commits - c0.commits).toBe(1);
  expect(cMid.commits - cLaunch.commits).toBe(0);
  expect(cMid.layouts - cLaunch.layouts).toBe(0);
  expect(cEnd.commits - c0.commits).toBe(2);
  expect(app.layout("id:seg-opt-a")!.width).toBe(wA0);
  expect(app.layout("id:seg-opt-b")!.width).toBe(wB0);
  expect(app.layout("id:seg-primary-pill")).toBeNull();
});
