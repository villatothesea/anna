import { expect, open, test } from "nsh/test";

interface SwitchSample {
  label: string;
  wallMs: number;
  clickCommits: number;
  commits: number;
  ops: number;
  mountItems: number;
  layouts: number;
  textMeasures: number;
  rpcs: number;
  rpcMethods: string[];
}

function readRpcCalls(app: Awaited<ReturnType<typeof open>>): string[] {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => String((p.data as { method?: string })?.method ?? ""));
}

async function measureAction(
  app: Awaited<ReturnType<typeof open>>,
  label: string,
  action: () => Promise<void>,
  settleMs = 0,
): Promise<SwitchSample> {
  const beforeWork = app.workCounts();
  const beforeRpcs = readRpcCalls(app).length;
  const t0 = performance.now();
  await action();
  const wallMs = Number((performance.now() - t0).toFixed(2));
  const afterClickWork = app.workCounts();
  if (settleMs > 0) {
    await app.wait(settleMs);
  }
  const afterWork = app.workCounts();
  const allRpcs = readRpcCalls(app);
  const newRpcs = allRpcs.slice(beforeRpcs);
  return {
    label,
    wallMs,
    clickCommits: afterClickWork.commits - beforeWork.commits,
    commits: afterWork.commits - beforeWork.commits,
    ops: afterWork.ops - beforeWork.ops,
    mountItems: afterWork.mountItems - beforeWork.mountItems,
    layouts: afterWork.layouts - beforeWork.layouts,
    textMeasures: afterWork.textMeasures - beforeWork.textMeasures,
    rpcs: newRpcs.length,
    rpcMethods: newRpcs,
  };
}

const SETTINGS_TAB_IDS = [
  "providers",
  "orchestration",
  "guardrails",
  "mcp",
  "remote",
  "fastsh",
  "plugins",
  "about",
] as const;

test("GATE-1A..3C · 7-dimension tab & session switch hard gates (Settings, Briefing, Multi-Worker LRU, Eviction, Drag)", async () => {
  const app = await open("./tabAndSessionSwitchGates.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    reducedMotion: true,
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });
  await app.wait(120);

  // =========================================================================
  // GATE-2B: Briefing V2 project filter pills (All -> Alpha -> Beta -> All)
  // while ANNA has 50 mounted rich Markdown messages (R-6 activeBasePath decouple)
  // =========================================================================
  const gate2bSamples: SwitchSample[] = [];
  for (const [label, testId] of [
    ["briefing:All->Alpha", "briefing-v2-filter-proj-alpha"],
    ["briefing:Alpha->Beta", "briefing-v2-filter-proj-beta"],
    ["briefing:Beta->All", "briefing-v2-filter-all"],
  ] as const) {
    gate2bSamples.push(
      await measureAction(app, label, async () => {
        await app.press(`id:${testId}`);
      }),
    );
  }

  // Baseline right-pane drag BEFORE Settings + 7 sub-tabs + 2 Workers are kept-alive resident
  const baselineRightBefore = app.workCounts();
  await app.drag("id:right-pane-resize-handle", { x: -100 }, { hold: 0 });
  const baselineRightAfter = app.workCounts();
  const baselineRightLayoutsPerFrame = Number(
    ((baselineRightAfter.layouts - baselineRightBefore.layouts) / 10).toFixed(1),
  );
  // Restore right pane width cleanly
  await app.drag("id:right-pane-resize-handle", { x: 100 }, { hold: 0 });
  await app.wait(60);

  // =========================================================================
  // GATE-1A: Settings 7 sub-tabs Round 1 cold traversal (1 commit each, lazy Collapsible)
  // =========================================================================
  const openSettingsCold = await measureAction(app, "overview->settings(providers:cold)", async () => {
    await app.press("id:topbar-settings-btn");
  });

  const gate1aSamples: SwitchSample[] = [openSettingsCold];
  for (const tabId of SETTINGS_TAB_IDS.slice(1)) {
    gate1aSamples.push(
      await measureAction(app, `settings:cold->${tabId}`, async () => {
        await app.press(`id:settings-tab-${tabId}`);
      }),
    );
  }
  await app.press("id:settings-tab-providers");
  await app.wait(20);

  // =========================================================================
  // GATE-1B: Settings 7 sub-tabs Rounds 2-4 hot traversal (all kept-alive, 0 RPC)
  // =========================================================================
  const gate1bSamples: SwitchSample[] = [];
  for (let round = 2; round <= 4; round++) {
    for (const tabId of [...SETTINGS_TAB_IDS.slice(1), "providers"] as const) {
      gate1bSamples.push(
        await measureAction(app, `settings:r${round}->${tabId}`, async () => {
          await app.press(`id:settings-tab-${tabId}`);
        }),
      );
    }
  }

  // =========================================================================
  // GATE-2A: Briefing (Overview) <-> Settings (guardrails / providers / remote)
  // Rounds 2-4 hot round-trips (0 RPC, 1 commit, frozen keep-alive)
  // =========================================================================
  await app.press("id:topbar-settings-btn");
  await app.press("id:topbar-settings-btn");
  const gate2aSamples: SwitchSample[] = [];
  for (const targetTab of ["guardrails", "providers", "remote"] as const) {
    await app.press(`id:settings-tab-${targetTab}`);
    for (let round = 2; round <= 4; round++) {
      gate2aSamples.push(
        await measureAction(app, `settings(${targetTab})->overview:r${round}`, async () => {
          await app.press("id:topbar-settings-btn");
        }),
      );
      gate2aSamples.push(
        await measureAction(app, `overview->settings(${targetTab}):r${round}`, async () => {
          await app.press("id:topbar-settings-btn");
        }),
      );
    }
  }
  // Return right pane to Overview for session switch & drag gates
  await app.press("id:topbar-settings-btn");
  await app.wait(20);
  // C-050: Settings is a 15s TTL slot now; let its one-off background teardown land here instead
  // of inside whichever session-switch sample happens to be measured 15s later.
  await app.wait(16_000);

  // =========================================================================
  // GATE-3A: Warm ANNA <-> Worker A, ANNA <-> Worker B, Worker A <-> Worker B
  // (K=2 LRU Worker pool, rounds 2-3)
  // =========================================================================
  const coldToA = await measureAction(app, "session:ANNA->A(cold)", async () => {
    await app.press("id:subagent-sa-a");
  }, 80);
  const coldAToB = await measureAction(app, "session:A->B(cold)", async () => {
    await app.press("id:subagent-sa-b");
  }, 80);
  await app.press("id:sidebar-card-anna");
  await app.wait(80);

  const gate3aSamples: SwitchSample[] = [];
  for (let round = 2; round <= 3; round++) {
    gate3aSamples.push(
      await measureAction(app, `session:ANNA->A:r${round}`, async () => {
        await app.press("id:subagent-sa-a");
      }),
    );
    gate3aSamples.push(
      await measureAction(app, `session:A->B:r${round}`, async () => {
        await app.press("id:subagent-sa-b");
      }),
    );
    gate3aSamples.push(
      await measureAction(app, `session:B->A:r${round}`, async () => {
        await app.press("id:subagent-sa-a");
      }),
    );
    gate3aSamples.push(
      await measureAction(app, `session:A->ANNA:r${round}`, async () => {
        await app.press("id:sidebar-card-anna");
      }),
    );
    gate3aSamples.push(
      await measureAction(app, `session:ANNA->B:r${round}`, async () => {
        await app.press("id:subagent-sa-b");
      }),
    );
    gate3aSamples.push(
      await measureAction(app, `session:B->ANNA:r${round}`, async () => {
        await app.press("id:sidebar-card-anna");
      }),
    );
  }

  // =========================================================================
  // GATE-3B: 3rd Worker C cross-project eviction & C -> A -> B -> C -> A -> B
  // multi-round revisits (anti 157-commit virtualization ping-pong storm gate!)
  // =========================================================================
  const coldToC = await measureAction(app, "session:ANNA->C(cold)", async () => {
    await app.press("id:subagent-sa-c");
  }, 40);

  const gate3bSamples: SwitchSample[] = [];
  for (const [label, target] of [
    ["evict:C->A(revisit1)", "subagent-sa-a"],
    ["evict:A->B(revisit1)", "subagent-sa-b"],
    ["evict:B->C(revisit2)", "subagent-sa-c"],
    ["evict:C->A(revisit2)", "subagent-sa-a"],
    ["evict:A->B(revisit2)", "subagent-sa-b"],
    ["evict:B->C(revisit3)", "subagent-sa-c"],
  ] as const) {
    gate3bSamples.push(
      await measureAction(app, label, async () => {
        await app.press(`id:${target}`);
      }, 40),
    );
  }

  // =========================================================================
  // GATE-3C: Left & right sidebar 10-frame drag AFTER Settings (all 7 sub-tabs)
  // + 2 Workers are kept-alive resident (verifies frozen keep-alive adds ~0 drag layouts)
  // =========================================================================
  await app.press("id:sidebar-card-anna");
  await app.wait(60);

  const leftFrames = 10;
  const leftBefore = app.workCounts();
  const leftRpcBefore = readRpcCalls(app).length;
  await app.drag("role:adjustable", { x: 100 }, { hold: 0 });
  const leftAfter = app.workCounts();
  const leftRpcAfter = readRpcCalls(app).length;
  const leftDrag = {
    commitsPerFrame: Number(((leftAfter.commits - leftBefore.commits) / leftFrames).toFixed(2)),
    layoutsPerFrame: Number(((leftAfter.layouts - leftBefore.layouts) / leftFrames).toFixed(1)),
    textMeasuresPerFrame: Number(((leftAfter.textMeasures - leftBefore.textMeasures) / leftFrames).toFixed(2)),
    rpcs: leftRpcAfter - leftRpcBefore,
  };

  await app.wait(60);
  const rightFrames = 10;
  const rightBefore = app.workCounts();
  const rightRpcBefore = readRpcCalls(app).length;
  await app.drag("id:right-pane-resize-handle", { x: -100 }, { hold: 0 });
  const rightAfter = app.workCounts();
  const rightRpcAfter = readRpcCalls(app).length;
  const rightDrag = {
    commitsPerFrame: Number(((rightAfter.commits - rightBefore.commits) / rightFrames).toFixed(2)),
    layoutsPerFrame: Number(((rightAfter.layouts - rightBefore.layouts) / rightFrames).toFixed(1)),
    layoutsDeltaVsBaseline: Number(
      ((rightAfter.layouts - rightBefore.layouts) / rightFrames - baselineRightLayoutsPerFrame).toFixed(1),
    ),
    textMeasuresPerFrame: Number(((rightAfter.textMeasures - rightBefore.textMeasures) / rightFrames).toFixed(2)),
    rpcs: rightRpcAfter - rightRpcBefore,
  };

  console.log(
    "SEVEN_GATES_METRICS=" +
      JSON.stringify({
        gate1a: gate1aSamples,
        gate1bMax: {
          commits: Math.max(...gate1bSamples.map((s) => s.commits)),
          ops: Math.max(...gate1bSamples.map((s) => s.ops)),
          mountItems: Math.max(...gate1bSamples.map((s) => s.mountItems)),
          layouts: Math.max(...gate1bSamples.map((s) => s.layouts)),
          textMeasures: Math.max(...gate1bSamples.map((s) => s.textMeasures)),
          rpcs: Math.max(...gate1bSamples.map((s) => s.rpcs)),
          wallMsMax: Math.max(...gate1bSamples.map((s) => s.wallMs)),
        },
        gate2aMax: {
          commits: Math.max(...gate2aSamples.map((s) => s.commits)),
          ops: Math.max(...gate2aSamples.map((s) => s.ops)),
          mountItems: Math.max(...gate2aSamples.map((s) => s.mountItems)),
          layouts: Math.max(...gate2aSamples.map((s) => s.layouts)),
          textMeasures: Math.max(...gate2aSamples.map((s) => s.textMeasures)),
          rpcs: Math.max(...gate2aSamples.map((s) => s.rpcs)),
          wallMsMax: Math.max(...gate2aSamples.map((s) => s.wallMs)),
        },
        gate2a: gate2aSamples.filter((s) => s.commits !== 1 || s.wallMs > 40),
        gate2b: gate2bSamples,
        coldSessions: [coldToA, coldAToB, coldToC],
        gate3aMax: {
          commits: Math.max(...gate3aSamples.map((s) => s.commits)),
          ops: Math.max(...gate3aSamples.map((s) => s.ops)),
          mountItems: Math.max(...gate3aSamples.map((s) => s.mountItems)),
          layouts: Math.max(...gate3aSamples.map((s) => s.layouts)),
          textMeasures: Math.max(...gate3aSamples.map((s) => s.textMeasures)),
          rpcs: Math.max(...gate3aSamples.map((s) => s.rpcs)),
          wallMsMax: Math.max(...gate3aSamples.map((s) => s.wallMs)),
        },
        gate3b: gate3bSamples,
        gate3c: { baselineRightLayoutsPerFrame, leftDrag, rightDrag },
      }),
  );

  // =========================================================================
  // HARD ASSERTIONS — ALL 7 GATES
  // =========================================================================

  // GATE-1A: Settings 8 sub-tabs round-1 cold traversal (zero second measurement commit!)
  for (const s of gate1aSamples) {
    const isProviders = s.label.includes("providers");
    const isGuardrails = s.label.includes("guardrails");
    expect(s.commits).toBeLessThanOrEqual(1);
    // C-287: Providers tab now renders 11 collapsed CLI cards (up from 4), still well under
    // the 1600/1450 standard Settings tab budget and <10ms cold wall time.
    expect(s.ops).toBeLessThanOrEqual(isProviders ? 1350 : 1600);
    // C-050: +20 for the hidden Briefing's spinners pausing (one native `phase.stop()` each) the
    // moment Settings covers it, instead of animating invisibly forever.
    expect(s.mountItems).toBeLessThanOrEqual(isProviders ? 1250 : 1450);
    expect(s.layouts).toBeLessThanOrEqual(isGuardrails ? 960 : 900);
    expect(s.textMeasures).toBeLessThanOrEqual(isGuardrails ? 165 : 150);
    expect(s.rpcs).toBeLessThanOrEqual(3);
  }

  // GATE-1B: Settings 7 sub-tabs rounds 2-4 hot traversal (frozen keep-alive, 0 RPC)
  for (const s of gate1bSamples) {
    expect(s.commits).toBe(1);
    expect(s.ops).toBeLessThanOrEqual(80);
    expect(s.mountItems).toBeLessThanOrEqual(90);
    expect(s.layouts).toBeLessThanOrEqual(40);
    expect(s.textMeasures).toBe(0);
    expect(s.rpcs).toBe(0);
  }

  // GATE-2A: Briefing <-> Settings hot round-trips (frozen keep-alive, 0 RPC)
  for (const s of gate2aSamples) {
    expect(s.commits).toBe(1);
    expect(s.ops).toBeLessThanOrEqual(80);
    expect(s.mountItems).toBeLessThanOrEqual(90);
    expect(s.layouts).toBeLessThanOrEqual(40);
    expect(s.textMeasures).toBe(0);
    expect(s.rpcs).toBe(0);
  }

  // GATE-2B: Briefing V2 project filter pills (R-6 decoupled from ANNA 50-msg Markdown stream)
  for (const s of gate2bSamples) {
    expect(s.commits).toBeLessThanOrEqual(1);
    expect(s.ops).toBeLessThanOrEqual(1600);
    expect(s.mountItems).toBeLessThanOrEqual(1400);
    expect(s.layouts).toBeLessThanOrEqual(1000);
    expect(s.textMeasures).toBeLessThanOrEqual(25);
    expect(s.rpcs).toBe(0);
  }

  // GATE-3A: ANNA <-> Worker A <-> Worker B hot switches inside K=2 LRU pool
  for (const s of gate3aSamples) {
    const isAgentToAgent = s.label.includes(":A->B:") || s.label.includes(":B->A:");
    expect(s.commits).toBe(1);
    expect(s.ops).toBeLessThanOrEqual(isAgentToAgent ? 180 : 250);
    expect(s.mountItems).toBeLessThanOrEqual(isAgentToAgent ? 95 : 190);
    expect(s.layouts).toBeLessThanOrEqual(isAgentToAgent ? 30 : 120);
    expect(s.textMeasures).toBeLessThanOrEqual(4);
    expect(s.rpcs).toBe(0);
  }

  // GATE-3B: 3rd Worker C cross-project eviction & multi-round revisits (anti 157-commit storm!)
  for (let i = 0; i < gate3bSamples.length; i++) {
    const s = gate3bSamples[i]!;
    expect(s.commits).toBeLessThanOrEqual(5);
    expect(s.ops).toBeLessThanOrEqual(1200);
    expect(s.mountItems).toBeLessThanOrEqual(1600);
    expect(s.layouts).toBeLessThanOrEqual(1200);
    if (i >= 2) {
      expect(s.textMeasures).toBeLessThanOrEqual(10);
    }
    expect(s.rpcs).toBe(0);
  }

  // GATE-3C: Left & right sidebar horizontal drag with Settings (7 tabs) + 2 Workers kept-alive
  expect(leftDrag.commitsPerFrame).toBeLessThanOrEqual(1.2);
  expect(leftDrag.layoutsPerFrame).toBeLessThanOrEqual(450);
  expect(leftDrag.textMeasuresPerFrame).toBeLessThanOrEqual(28);
  expect(leftDrag.rpcs).toBe(0);
  expect(rightDrag.commitsPerFrame).toBeLessThanOrEqual(1.2);
  expect(rightDrag.layoutsDeltaVsBaseline).toBeLessThanOrEqual(15);
  expect(rightDrag.rpcs).toBe(0);
});

test("GATE-3B (Animated Clock) · Multi-Worker A -> B -> C -> A -> B revisit has zero virtualization ping-pong storm", async () => {
  const app = await open("./tabAndSessionSwitchGates.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    reducedMotion: false,
    clock: {},
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });
  await app.wait(120);

  // Cold visits to hydrate A, B, C height caches
  for (const target of ["subagent-sa-a", "subagent-sa-b", "subagent-sa-c"] as const) {
    await app.press(`id:${target}`);
    await app.wait(300);
  }

  // Eviction revisits under animated clock (previously exploded to 158 commits / 28,664 layouts / 23,068 ops!)
  const samples: SwitchSample[] = [];
  for (const [label, target] of [
    ["anim-evict:C->A", "subagent-sa-a"],
    ["anim-evict:A->B", "subagent-sa-b"],
    ["anim-evict:B->C", "subagent-sa-c"],
    ["anim-evict:C->A(2)", "subagent-sa-a"],
  ] as const) {
    samples.push(
      await measureAction(
        app,
        label,
        async () => {
          await app.press(`id:${target}`);
        },
        300,
      ),
    );
  }

  console.log("ANIMATED_EVICT_GATE=" + JSON.stringify(samples));

  for (const s of samples) {
    expect(s.commits).toBeLessThanOrEqual(6);
    expect(s.ops).toBeLessThanOrEqual(1600);
    expect(s.mountItems).toBeLessThanOrEqual(2000);
    expect(s.layouts).toBeLessThanOrEqual(1400);
    expect(s.rpcs).toBe(0);
  }
});
