import { expect, open, test } from "nsh/test";
import type { TaskCardRecord } from "../client/types";
import { en, zh } from "../i18n";

function makeCard(overrides: Partial<TaskCardRecord> = {}): TaskCardRecord {
  const now = Date.now();
  return {
    id: overrides.id ?? "tc_diff_1",
    projectId: overrides.projectId ?? "proj-app-core",
    seq: overrides.seq ?? 901,
    code: overrides.code ?? "C-901",
    subAgentId: overrides.subAgentId ?? "ag-api-01",
    workerCode: overrides.workerCode ?? "BE-API",
    fromCardId: overrides.fromCardId ?? null,
    releaseId: overrides.releaseId ?? null,
    kind: overrides.kind ?? "code",
    title: overrides.title ?? "测试代码行数统计模式",
    goalSummary: overrides.goalSummary ?? null,
    items: overrides.items ?? [{ id: "chk_1", title: "完成改造", checked: true, updatedAt: now }],
    feedbackMd: overrides.feedbackMd ?? "已完成",
    livePhase: overrides.livePhase ?? null,
    liveSummary: overrides.liveSummary ?? null,
    status: overrides.status ?? "review",
    baseCommit: overrides.baseCommit ?? "aaaa1111",
    headCommit: overrides.headCommit ?? "cccc3333",
    cardBaseCommit: overrides.cardBaseCommit ?? "bbbb2222",
    commits: overrides.commits ?? ["cccc3333"],
    mergedCommit: overrides.mergedCommit ?? null,
    diffAdd: overrides.diffAdd ?? 120,
    diffDel: overrides.diffDel ?? 18,
    cardDiffAdd: overrides.cardDiffAdd !== undefined ? overrides.cardDiffAdd : 25,
    cardDiffDel: overrides.cardDiffDel !== undefined ? overrides.cardDiffDel : 4,
    changedFiles: overrides.changedFiles ?? ["src/app.ts"],
    verifyPassed: overrides.verifyPassed ?? true,
    affectedChannels: overrides.affectedChannels ?? [],
    releasedChannels: overrides.releasedChannels ?? [],
    branch: overrides.branch ?? "wt/be-api",
    isolationMode: overrides.isolationMode ?? "worktree",
    cliDriver: overrides.cliDriver ?? "antigravity",
    modelId: overrides.modelId ?? "gemini-4-neon",
    thinking: overrides.thinking ?? "high",
    allowedPaths: overrides.allowedPaths ?? ["**"],
    createdAt: overrides.createdAt ?? now - 10_000,
    updatedAt: overrides.updatedAt ?? now,
    mergedAt: overrides.mergedAt ?? null,
    releasedAt: overrides.releasedAt ?? null,
    archivedAt: overrides.archivedAt ?? null,
  };
}

test("diffStatDisplay bilingual i18n keys exist in both zh and en", () => {
  const keys = [
    "settings.diffStatDisplayHeader",
    "settings.diffStatDisplayHint",
    "settings.diffStatDisplayHidden",
    "settings.diffStatDisplayCard",
    "settings.diffStatDisplayBranch",
    "briefingV2.viewDiff",
  ] as const;
  for (const k of keys) {
    expect(zh[k].length).toBeGreaterThan(0);
    expect(en[k].length).toBeGreaterThan(0);
  }
  expect(zh["briefingV2.viewDiff"]).toBe("查看代码变更");
});

test("diffStatDisplay headless UI: merges Diff icon & clickable +add -del in one slot, omits slot on no-diff cards, and switches cleanly between hidden / card / branch", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  const projId = "proj-app-core";
  await app.host.send("anna.event", {
    seqId: 9901,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_net_1",
        projectId: projId,
        seq: 901,
        code: "C-901",
        subAgentId: "ar-1a",
        workerCode: "ARENA-1A",
        diffAdd: 120,
        diffDel: 18,
        cardDiffAdd: 25,
        cardDiffDel: 4,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9902,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_legacy_1",
        projectId: projId,
        seq: 902,
        code: "C-902",
        subAgentId: "ag-legacy",
        workerCode: "LEGACY",
        diffAdd: 42,
        diffDel: 7,
        cardDiffAdd: null,
        cardDiffDel: null,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9903,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_nodiff_1",
        projectId: projId,
        seq: 903,
        code: "C-903",
        subAgentId: "ag-research",
        workerCode: "RESEARCH",
        kind: "research",
        diffAdd: 0,
        diffDel: 0,
        cardDiffAdd: 0,
        cardDiffDel: 0,
        changedFiles: [],
      }),
    },
  });

  // 1. Default mode is strictly "hidden":
  //    - Sidebar has zero diff badges
  //    - Collapsed card header has NO ± icon (relocated to bottom ⚙ 工程信息 bar in C-131)
  //    - Expanding C-901 shows lightweight ± icon inside ⚙ 工程信息 bar (no +xxx -yyy)
  //    - No-diff/non-code card renders neither ± icon nor stats
  expect(app.layout(`id:sidebar-project-diff-stat-${projId}`)).toBeNull();
  expect(app.layout(`id:sidebar-agent-diff-stat-ar-1a`)).toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_net_1")).toBeNull();
  await app.wait(40);
  await app.press("id:briefing-v2-card-row-tc_net_1");
  expect(app.layout("id:briefing-v2-open-diff-tc_net_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-icon-tc_net_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-diff-stat-tc_net_1")).toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_nodiff_1")).toBeNull();

  // 2. Open Settings → Workspace and verify 3-way SegmentedControl defaults to "hidden"
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  expect(app.layout("id:settings-seg-diff-stat-display")).not.toBeNull();
  expect(app.accessibility("id:settings-diff-stat-hidden")?.selected).toBe(true);
  expect(app.accessibility("id:settings-diff-stat-card")?.selected).toBe(false);
  expect(app.accessibility("id:settings-diff-stat-branch")?.selected).toBe(false);

  // 3. Switch to "card" mode (当前卡 C)
  await app.press("id:settings-diff-stat-card");
  expect(app.accessibility("id:settings-diff-stat-card")?.selected).toBe(true);
  await app.press("id:topbar-settings-btn");

  // LeftSidebar project row shows aggregate total; worker ar-1a shows net (+25 -4)
  expect(app.layout(`id:sidebar-project-diff-stat-${projId}`)).not.toBeNull();
  expect(app.layout(`id:sidebar-agent-diff-stat-ar-1a`)).not.toBeNull();
  expect(app.layout(`id:sidebar-agent-diff-stat-ar-1a >> text:+25`)).not.toBeNull();
  expect(app.layout(`id:sidebar-agent-diff-stat-ar-1a >> text:-4`)).not.toBeNull();

  // Briefing C-901 (already expanded): standalone ± icon is GONE; +25 -4 is the clickable Diff entry inside ⚙ 工程信息 bar
  expect(app.layout("id:briefing-v2-open-diff-icon-tc_net_1")).toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_net_1")).not.toBeNull();
  expect(app.accessibility("id:briefing-v2-open-diff-tc_net_1")?.label).toBe("查看代码变更");
  expect(app.layout("id:briefing-v2-card-diff-stat-tc_net_1 >> text:+25")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-diff-stat-tc_net_1 >> text:-4")).not.toBeNull();

  // Legacy card C-902 (expand it) gracefully falls back to +42 -7 (no ± icon); no-diff card C-903 still omitted
  await app.press("id:briefing-v2-card-row-tc_legacy_1");
  expect(app.layout("id:briefing-v2-open-diff-icon-tc_legacy_1")).toBeNull();
  expect(app.layout("id:briefing-v2-card-diff-stat-tc_legacy_1 >> text:+42")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-diff-stat-tc_legacy_1 >> text:-7")).not.toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_nodiff_1")).toBeNull();

  // Re-expand C-901 and click the merged +25 -4 entry in ⚙ 工程信息 bar → opens the Diff Review pane directly
  await app.press("id:briefing-v2-card-row-tc_net_1");
  await app.press("id:briefing-v2-open-diff-tc_net_1");
  expect(app.layout("id:native-diff-view")).not.toBeNull();

  // Navigate back to ANNA global briefing
  await app.press("id:sidebar-card-anna");

  // 4. Switch to "branch" mode (相对主干 main)
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-diff-stat-branch");
  expect(app.accessibility("id:settings-diff-stat-branch")?.selected).toBe(true);
  await app.press("id:topbar-settings-btn");

  // C-901 merged Diff slot in ⚙ 工程信息 bar now shows branch cumulative +120 -18 (still no standalone ± icon)
  expect(app.layout("id:briefing-v2-open-diff-icon-tc_net_1")).toBeNull();
  expect(app.layout("id:briefing-v2-card-diff-stat-tc_net_1 >> text:+120")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-diff-stat-tc_net_1 >> text:-18")).not.toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_nodiff_1")).toBeNull();

  // 5. Switch back to "hidden" → +120 -18 disappears and lightweight ± icon returns in the exact same ⚙ 工程信息 slot
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-diff-stat-hidden");
  await app.press("id:topbar-settings-btn");
  expect(app.layout(`id:sidebar-project-diff-stat-${projId}`)).toBeNull();
  expect(app.layout(`id:sidebar-agent-diff-stat-ar-1a`)).toBeNull();
  expect(app.layout("id:briefing-v2-card-diff-stat-tc_net_1")).toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-icon-tc_net_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_nodiff_1")).toBeNull();
});
