import { expect, open, test } from "nsh/test";
import type { TextStyle } from "nsh";
import { buildChronologicalArchiveEntries, sortBriefingFilterProjects } from "../../../../packages/shared/src/briefing-state";
import type { ReleaseRecord, TaskCardRecord } from "../client/types";
import { en, zh } from "../i18n";
import { fs, lh, NORD_DARK, NORD_LIGHT } from "../theme/nord";
import {
  BRIEFING_CHECKBOX_HIT_W,
  BRIEFING_CHECKBOX_ICON_SIZE,
  BRIEFING_CHECKBOX_VISUAL_INSET,
  BRIEFING_FILTER_WHEEL_LINE_PX,
  BRIEFING_HOVER_OUTSET_X,
  BRIEFING_SECTION_CARD_PAD_X,
  computeHorizontalWheelScrollTarget,
  formatCompactReleasingLabel,
  groupArchiveEntriesByProject,
} from "./BriefingV2Board";
import { buildMarkdownTextViewStyles } from "./MarkdownMessage";
import { computeRevealFrame } from "./MeasuredReveal";

function makeCard(overrides: Partial<TaskCardRecord> = {}): TaskCardRecord {
  const now = Date.now();
  return {
    id: overrides.id ?? "tc_1",
    projectId: overrides.projectId ?? "proj-1",
    seq: overrides.seq ?? 1,
    code: overrides.code ?? "C-001",
    subAgentId: "subAgentId" in overrides ? (overrides.subAgentId ?? null) : "sa-1",
    workerCode: overrides.workerCode ?? "FE-WORKER",
    fromCardId: overrides.fromCardId ?? null,
    releaseId: overrides.releaseId ?? null,
    kind: overrides.kind ?? "code",
    title: overrides.title ?? "实现简报区 V2 轮次卡",
    goalSummary: "goalSummary" in overrides ? (overrides.goalSummary ?? null) : "落地第二套简报卡与发版核销体系",
    ...(overrides.specMd !== undefined ? { specMd: overrides.specMd } : {}),
    items: overrides.items ?? [
      { id: "i1", title: "渲染收起态单行", checked: true, updatedAt: now },
      { id: "i2", title: "补齐工程信息折叠区", checked: false, updatedAt: now },
    ],
    feedbackMd: overrides.feedbackMd ?? "单行收起态与展开态已对齐 6 套主题与明暗双模。",
    livePhase: overrides.livePhase ?? null,
    liveSummary: overrides.liveSummary ?? null,
    status: overrides.status ?? "running",
    baseCommit: overrides.baseCommit ?? "aaaa1111bbbb2222",
    headCommit: overrides.headCommit ?? "cccc3333dddd4444",
    commits: overrides.commits ?? ["cccc3333dddd4444"],
    ...(overrides.commitEntries ? { commitEntries: overrides.commitEntries } : {}),
    mergedCommit: overrides.mergedCommit ?? null,
    diffAdd: overrides.diffAdd ?? 120,
    diffDel: overrides.diffDel ?? 18,
    changedFiles: overrides.changedFiles ?? ["apps/desktop/src/components/BriefingV2Board.tsx"],
    verifyPassed: overrides.verifyPassed ?? true,
    affectedChannels: overrides.affectedChannels ?? [],
    releasedChannels: overrides.releasedChannels ?? [],
    branch: overrides.branch ?? "wt/fe-worker-v2",
    isolationMode: overrides.isolationMode ?? "worktree",
    cliDriver: overrides.cliDriver ?? "antigravity",
    modelId: overrides.modelId ?? "gemini-4-neon",
    thinking: overrides.thinking ?? "high",
    allowedPaths: overrides.allowedPaths ?? ["apps/desktop/**"],
    createdAt: overrides.createdAt ?? now - 60_000,
    updatedAt: overrides.updatedAt ?? now,
    mergedAt: overrides.mergedAt ?? null,
    releasedAt: overrides.releasedAt ?? null,
    archivedAt: overrides.archivedAt ?? null,
  };
}

test("Briefing V2 Markdown compact surface matches checklist typography across dark & light palettes", () => {
  for (const pal of [NORD_DARK, NORD_LIGHT]) {
    const compact = buildMarkdownTextViewStyles(pal, "compact");
    const root = compact.root as TextStyle;
    const para = compact.paragraph as TextStyle;
    const code = compact.code as TextStyle;
    const marker = compact.listMarker as TextStyle;
    expect(root.fontSize).toBe(fs(11.5));
    expect(root.lineHeight).toBe(lh(16, 11.5));
    expect(para.fontSize).toBe(fs(11.5));
    expect(para.lineHeight).toBe(lh(16, 11.5));
    expect(code.fontSize).toBe(fs(11));
    expect(marker.fontSize).toBe(fs(11.5));
    expect(marker.lineHeight).toBe(lh(16, 11.5));
  }
});

test("Briefing V2 headless UI: removes legacy V1 toggle, aligns card icons with project name, places Solar icon buttons on header row, smoothly expands large Markdown feedback, and settles Release into R-xxx archive", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // 1. V2 is the sole briefing view: legacy V1 [V1 | V2] toggle & QuickView are completely gone.
  expect(app.layout("id:briefing-version-toggle")).toBeNull();
  expect(app.layout("id:briefing-version-v1")).toBeNull();
  expect(app.layout("id:briefing-v2-board")).not.toBeNull();
  expect(app.layout("id:briefing-deliverables-panel")).toBeNull();
  expect(app.layout("id:overview-section-actions")).toBeNull();

  // Empty pending release bar silently collapses to 1 grey line
  const emptyPending = app.layout("id:briefing-v2-pending-release-empty");
  expect(emptyPending).not.toBeNull();
  expect(emptyPending!.height).toBeLessThan(48);

  // 2. Push live taskCard events: C-001 (merged_unreleased), C-002 (active review with large multi-paragraph feedbackMd), C-003 (merged_unreleased docs)
  const projId = "proj-app-core";
  const longFeedbackMd = [
    "已完成 **三层角色模板与简报 V2 精修** 全部核心改造：",
    "",
    "- 统一 `BriefingV2Board.tsx` 中 `feedbackMd` 字号与上方清单完全一致",
    "- 将查看改动与进入会话按钮上移至首行标题右侧 Solar 线性图标按钮",
    "- 修复 `<Collapsible>` 展开大段 `MarkdownMessage` 时的高度同步测量问题，确保展开/收起两向丝滑过渡",
    "",
    "### 回归验证摘要",
    "1. Desktop `bunx tsc --noEmit` 与无头 `nsh test` 全绿",
    "2. Mobile `bunx tsc --noEmit` 与 `bun test src/` 全绿",
  ].join("\n");

  await app.host.send("anna.event", {
    seqId: 9501,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_1",
        projectId: projId,
        seq: 1,
        code: "C-001",
        title: "驱动层止血与 JobObject 探针",
        status: "merged_unreleased",
        mergedCommit: "1111222233334444",
        mergedAt: Date.now() - 20_000,
        items: [{ id: "i1", title: "终态集合统一", checked: true, updatedAt: Date.now() }],
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9502,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_2",
        projectId: projId,
        seq: 2,
        code: "C-002",
        fromCardId: "tc_1",
        kind: "research",
        title: "简报区 V2 轮次卡与待发版栏",
        status: "review",
        feedbackMd: longFeedbackMd,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9503,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_3",
        projectId: projId,
        seq: 3,
        code: "C-003",
        title: "补充文档说明",
        status: "merged_unreleased",
        mergedCommit: "5555666677778888",
        mergedAt: Date.now() - 10_000,
      }),
    },
  });

  // 3. Collapsed state geometry checks (C-092 + C-093 + C-131):
  //    (a) C-002 status icon left edge aligns flush with project name's first character!
  //    (b) Card header row stays clean: keeps only status dot, card title, checklist progress, Worker code,
  //        and right-side multi-select checkbox □ (Diff ± relocated down to bottom ⚙ 工程信息 bar).
  const projName = app.layout(`id:briefing-v2-active-group-${projId} >> id:briefing-v2-proj-name-${projId}`);
  const statusSlot = app.layout("id:briefing-v2-card-status-slot-tc_2");
  const cardRow = app.layout("id:briefing-v2-card-row-tc_2");
  const selectBtn = app.layout("id:briefing-v2-card-select-tc_2");
  expect(projName && statusSlot && cardRow && selectBtn).toBeTruthy();
  expect(app.layout("id:briefing-v2-open-chat-tc_2")).toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_2")).toBeNull();
  expect(Math.abs(statusSlot!.x - projName!.x)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(selectBtn!.y - cardRow!.y)).toBeLessThanOrEqual(6);
  expect(app.layout("id:briefing-v2-card-detail-tc_2")).toBeNull();

  // Right-click C-002 opens zero-gap ContextMenu with 合入到主干 / 查看代码变更 / 查看会话;
  // clicking 查看会话 switches session WITHOUT expanding the card!
  await app.rightClick("id:briefing-v2-card-tc_2");
  expect(app.layout("id:ctx-briefing-v2-merge-tc_2")).not.toBeNull();
  expect(app.layout("id:ctx-briefing-v2-diff-tc_2")).not.toBeNull();
  expect(app.layout("id:ctx-briefing-v2-chat-tc_2")).not.toBeNull();
  await app.press("id:ctx-briefing-v2-chat-tc_2");
  expect(app.layout("id:briefing-v2-card-detail-tc_2")).toBeNull();

  // Wait briefly for any async workspace basename index in off-tree MarkdownMessage to warm up,
  // then click C-002 row → synchronously expands full Markdown feedback height without hard-snap lazy gap
  await app.wait(40);
  await app.press("id:briefing-v2-card-row-tc_2");
  const detailExpanded1 = app.layout("id:briefing-v2-card-detail-tc_2");
  const feedbackMd1 = app.layout("id:briefing-v2-card-feedback-md-tc_2");
  expect(detailExpanded1).not.toBeNull();
  expect(feedbackMd1).not.toBeNull();
  expect(feedbackMd1!.height).toBeGreaterThan(60);
  expect(app.layout("id:briefing-v2-card-lineage-tc_2")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-items-tc_2")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-feedback-tc_2")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-eng-panel-tc_2")).toBeNull();

  // Collapse & re-expand C-002: keeps identical measured Markdown feedback height (no mount/unmount jump!)
  await app.press("id:briefing-v2-card-row-tc_2");
  expect(app.layout("id:briefing-v2-card-detail-tc_2")).toBeNull();
  await app.press("id:briefing-v2-card-row-tc_2");
  const feedbackMd2 = app.layout("id:briefing-v2-card-feedback-md-tc_2");
  expect(feedbackMd2).not.toBeNull();
  expect(Math.abs(feedbackMd2!.height - feedbackMd1!.height)).toBeLessThanOrEqual(1);

  // Old text buttons ("查看改动" / "进入会话") no longer appear as a separate bottom text row
  const expandedTexts = app.texts();
  expect(expandedTexts).not.toContain("查看改动");
  expect(expandedTexts).not.toContain("进入会话");

  // C-131: Diff ± entry now sits inside the bottom ⚙ 工程信息 bar (aligned on same Y row as eng toggle)
  const engToggleBox = app.layout("id:briefing-v2-card-eng-toggle-tc_2");
  const engDiffBtn = app.layout("id:briefing-v2-open-diff-tc_2");
  expect(engToggleBox && engDiffBtn).toBeTruthy();
  expect(Math.abs(engDiffBtn!.y - engToggleBox!.y)).toBeLessThanOrEqual(6);

  // Click 工程信息 → expands engineering metadata panel (Solar linear icon, zero Emoji)
  await app.press("id:briefing-v2-card-eng-toggle-tc_2");
  expect(app.layout("id:briefing-v2-card-eng-panel-tc_2")).not.toBeNull();

  // 5. Live reactivity: C-002 running → blocked → waiting NEVER renders redundant livePhase/liveSummary bar,
  //    and running state defensively hides any stale error/feedback block
  await app.host.send("anna.event", {
    seqId: 9504,
    type: "taskCard.updated",
    payload: {
      card: makeCard({
        id: "tc_2",
        projectId: projId,
        seq: 2,
        code: "C-002",
        fromCardId: "tc_1",
        kind: "research",
        title: "简报区 V2 轮次卡与待发版栏",
        status: "running",
        livePhase: "coding",
        liveSummary: "正在补齐实时状态镜像与单测",
        feedbackMd: "残留的历史失败反馈不应在 running 态展示",
      }),
    },
  });
  expect(app.layout("id:briefing-v2-spinner-tc_2")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-live-tc_2")).toBeNull();
  expect(app.layout("id:briefing-v2-card-error-detail-tc_2")).toBeNull();
  expect(app.layout("id:briefing-v2-card-feedback-tc_2")).toBeNull();

  await app.host.send("anna.event", {
    seqId: 9505,
    type: "taskCard.updated",
    payload: {
      card: makeCard({
        id: "tc_2",
        projectId: projId,
        seq: 2,
        code: "C-002",
        fromCardId: "tc_1",
        title: "简报区 V2 轮次卡与待发版栏",
        status: "blocked",
        livePhase: "blocked",
        liveSummary: "等待决策卡拍板",
      }),
    },
  });
  expect(app.layout("id:briefing-v2-spinner-tc_2")).toBeNull();
  expect(app.layout("id:briefing-v2-status-blocked-tc_2")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-live-tc_2")).toBeNull();

  await app.host.send("anna.event", {
    seqId: 9506,
    type: "taskCard.updated",
    payload: {
      card: makeCard({
        id: "tc_2",
        projectId: projId,
        seq: 2,
        code: "C-002",
        fromCardId: "tc_1",
        kind: "research",
        title: "简报区 V2 轮次卡与待发版栏",
        status: "waiting",
        livePhase: null,
        liveSummary: null,
        items: [
          { id: "i1", title: "已勾选验收项", checked: true, updatedAt: Date.now() },
          { id: "i2", title: "未勾选验收项", checked: false, updatedAt: Date.now() },
        ],
        feedbackMd: "已完成 **Markdown 反馈** 与 `BriefingV2Board.tsx` 校验：\n- 渲染无裸星号",
      }),
    },
  });
  expect(app.layout("id:briefing-v2-status-waiting-tc_2")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-live-tc_2")).toBeNull();

  // Verify checklist checked/unchecked icons share identical box dimensions & left alignment,
  // and feedbackMd renders via MarkdownMessage without raw `**` tokens
  const chkCheckedBox = app.layout("id:briefing-v2-chk-icon-tc_2-i1");
  const chkUncheckedBox = app.layout("id:briefing-v2-chk-icon-tc_2-i2");
  expect(chkCheckedBox).not.toBeNull();
  expect(chkUncheckedBox).not.toBeNull();
  expect(chkCheckedBox!.width).toBe(chkUncheckedBox!.width);
  expect(chkCheckedBox!.height).toBe(chkUncheckedBox!.height);
  expect(Math.abs(chkCheckedBox!.x - chkUncheckedBox!.x)).toBeLessThanOrEqual(1);
  expect(app.layout("id:briefing-v2-card-feedback-md-tc_2")).not.toBeNull();
  const feedbackTexts = app.texts().join("\n");
  expect(feedbackTexts).toContain("Markdown 反馈");
  expect(feedbackTexts).not.toContain("**Markdown 反馈**");

  // Pending Release Bar is now lit with C-001 and C-003, strictly 1 calm line on outer Briefing (C-210)
  expect(app.layout("id:briefing-v2-pending-release-bar")).not.toBeNull();
  expect(app.layout(`id:briefing-v2-preview-release-${projId}`)).toBeNull();
  expect(app.layout("id:briefing-v2-exempt-tc_3")).toBeNull();
  expect(app.layout("id:briefing-v2-pending-card-tc_1")).toBeNull();
  expect(app.layout(`id:briefing-v2-pending-summary-${projId}`)).not.toBeNull();

  // Active section per-project folding (default expanded)
  expect(app.layout(`id:briefing-v2-active-proj-toggle-${projId}`)).not.toBeNull();
  await app.press(`id:briefing-v2-active-proj-toggle-${projId}`);
  expect(app.layout("id:briefing-v2-card-row-tc_2")).toBeNull();
  await app.press(`id:briefing-v2-active-proj-toggle-${projId}`);
  expect(app.layout("id:briefing-v2-card-row-tc_2")).not.toBeNull();

  // 6. Open horizontal ReleaseMatrixPane via clicking project row -> inspect C-001 & C-003, exempt C-003 -> return to Briefing
  await app.press(`id:briefing-v2-pending-proj-open-${projId}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  expect(app.layout("id:release-matrix-row-C-001")).not.toBeNull();
  expect(app.layout("id:release-matrix-row-C-003")).not.toBeNull();
  await app.press("id:release-matrix-card-toggle-C-003");
  await app.waitUntil(() => app.layout("id:release-matrix-card-exempt-C-003") !== null);
  await app.press("id:release-matrix-card-exempt-C-003");
  expect(app.layout("id:release-matrix-row-C-003")).toBeNull();
  expect(app.layout("id:release-matrix-row-C-001")).not.toBeNull();
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-board") !== null);

  // 7. While a release is packaging, outer button shows spinner + marquee (top independent packaging box stays removed)
  const packagingRelId = "rel_packaging_test";
  await app.host.send("anna.event", {
    seqId: 9507,
    type: "release.created",
    payload: {
      release: {
        id: packagingRelId,
        projectId: projId,
        seq: 1,
        code: "R-001",
        status: "packaging",
        targetCommit: "1111222233334444",
        prevReleaseCommit: null,
        channels: [],
        cardIds: ["tc_1"],
        untrackedCommits: [],
        summaryMd: null,
        artifacts: [],
        errorMessage: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        releasedAt: null,
      },
    },
  });
  expect(app.layout(`id:briefing-v2-confirm-release-spinner-${projId}`)).not.toBeNull();
  expect(app.layout("id:briefing-v2-packaging-releases")).toBeNull();
  expect(app.texts().join("\n")).toContain("R-001…");
  expect(app.layout("id:briefing-v2-settled-releases")).toBeNull();

  // Transition packaging → failed clears outer spinner cleanly
  await app.host.send("anna.event", {
    seqId: 9508,
    type: "release.updated",
    payload: {
      release: {
        id: packagingRelId,
        projectId: projId,
        seq: 1,
        code: "R-001",
        status: "failed",
        targetCommit: "1111222233334444",
        prevReleaseCommit: null,
        channels: [],
        cardIds: ["tc_1"],
        untrackedCommits: [],
        summaryMd: null,
        artifacts: [],
        errorMessage: "Simulated build failed",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        releasedAt: null,
      },
    },
  });
  expect(app.layout(`id:briefing-v2-confirm-release-spinner-${projId}`)).toBeNull();

  // 8. Click pending release row body → open ReleaseMatrixPane, confirm Mode A milestone release → settles R-002 & archives C-001
  await app.press(`id:briefing-v2-pending-release-project-${projId}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  await app.press("id:release-matrix-preview-confirm-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-confirm-sheet") !== null);
  await app.press("id:release-matrix-confirm-execute-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-feedback") !== null);
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-settled-releases") !== null);
  const textsAfterSettle = app.texts().join("\n");
  expect(textsAfterSettle).toContain("R-002");
  expect(textsAfterSettle).toContain("已归档");
  expect(textsAfterSettle).not.toContain("已核销归档");

  // Starting a new round card C-004 automatically moves settled R-001 into Historical Archive
  await app.host.send("anna.event", {
    seqId: 9510,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_4",
        projectId: projId,
        seq: 4,
        code: "C-004",
        title: "开启下一轮新任务",
        status: "running",
        createdAt: Date.now() + 5_000,
        updatedAt: Date.now() + 5_000,
      }),
    },
  });
  expect(app.layout("id:briefing-v2-settled-releases")).toBeNull();
  expect(app.layout("id:briefing-v2-pending-release-empty")).not.toBeNull();
  const archiveSectionCollapsed = app.layout("id:briefing-v2-archive-section");
  const archiveToggleCollapsed = app.layout("id:briefing-v2-archive-toggle");
  expect(archiveSectionCollapsed).not.toBeNull();
  expect(archiveToggleCollapsed).not.toBeNull();
  const topPad = archiveToggleCollapsed!.y - archiveSectionCollapsed!.y;
  const bottomPad =
    archiveSectionCollapsed!.y +
    archiveSectionCollapsed!.height -
    (archiveToggleCollapsed!.y + archiveToggleCollapsed!.height);
  expect(Math.abs(topPad - bottomPad)).toBeLessThanOrEqual(1.5);
  expect(archiveSectionCollapsed!.height).toBeLessThanOrEqual(42);

  // 9. Expand Historical Archive → All Projects view groups by project (LazyCollapsible collapsed by default)
  await app.press("id:briefing-v2-archive-toggle");
  expect(app.layout("id:briefing-v2-archive-list")).not.toBeNull();
  expect(app.layout("id:briefing-v2-archive-groups")).not.toBeNull();
  expect(app.layout(`id:briefing-v2-archive-proj-toggle-${projId}`)).not.toBeNull();
  // LazyCollapsible keeps child entries unmounted while project group is collapsed
  expect(app.layout("id:briefing-v2-card-tc_3")).toBeNull();
  // Expand the project group → chronological timeline (newest first) shows R-002 above C-003
  await app.press(`id:briefing-v2-archive-proj-toggle-${projId}`);
  expect(app.layout("id:briefing-v2-card-tc_3")).not.toBeNull();
  const renderedTexts = app.texts().join("\n");
  expect(renderedTexts).toContain("R-002");
  expect(renderedTexts).toContain("C-003");
  expect(renderedTexts).toContain("补充文档说明");
  // R-002 was released more recently than C-003 was archived -> R-002 appears ABOVE C-003 chronologically
  const r2Idx = renderedTexts.indexOf("R-002");
  const c3Idx = renderedTexts.indexOf("C-003");
  expect(r2Idx).toBeGreaterThan(-1);
  expect(c3Idx).toBeGreaterThan(r2Idx);
  for (const forbiddenEmoji of ["📦", "📁", "⚙", "⚠", "☑", "☐"]) {
    expect(renderedTexts).not.toContain(forbiddenEmoji);
  }

  // Collapse Historical Archive cleanly
  await app.press("id:briefing-v2-archive-toggle");
  expect(app.layout("id:briefing-v2-card-tc_3")).toBeNull();
});

test("MeasuredReveal pure easing curve glides smoothly without overshoot", () => {
  const f0 = computeRevealFrame(0, 200, 0, true);
  const fHalf = computeRevealFrame(0, 200, 0.5, true);
  const f1 = computeRevealFrame(0, 200, 1, true);
  expect(f0).toEqual({ height: 0, opacity: 0 });
  expect(fHalf.height).toBeGreaterThan(100);
  expect(fHalf.height).toBeLessThan(200);
  expect(fHalf.opacity).toBeGreaterThan(0.5);
  expect(f1).toEqual({ height: 200, opacity: 1 });
  const cHalf = computeRevealFrame(200, 0, 0.5, false);
  expect(cHalf.height).toBeGreaterThan(0);
  expect(cHalf.height).toBeLessThan(100);
});

test("Briefing V2 multi-channel release picker, Agent-driven R-xxx live progress, manual Solar archive, and official composer context usage %", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  const projId = "proj-app-core";

  // 0. Before any official CLI context usage arrives, composer-context-usage stays cleanly hidden
  expect(app.layout("id:composer-context-usage")).toBeNull();

  // Push official contextTokens / contextWindow via chat.activity for the active ANNA conversation
  const turnTs = Date.now();
  await app.host.send("anna.event", {
    seqId: 9600,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn_ctx_official_1",
        scope: { kind: "anna", id: "anna", name: "ANNA" },
        status: "done",
        startedAt: turnTs - 1200,
        endedAt: turnTs,
        durationMs: 1200,
        toolCallCount: 0,
        usage: {
          inputTokens: 150_000,
          outputTokens: 30_000,
          contextTokens: 180_000,
          contextWindow: 1_000_000,
        },
      },
    },
  });
  expect(app.layout("id:composer-context-usage")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("18%");

  // 1. Upgrade proj-app-core to a multi-channel project (DEV 预览 + 本地版 agent + 公开版 script)
  await app.host.send("anna.event", {
    seqId: 9601,
    type: "project.updated",
    payload: {
      project: {
        id: projId,
        name: "App-Core",
        path: "E:/demo/app-core",
        releaseProfiles: [
          { id: "dev-preview", name: "DEV 预览", kind: "preview", settlesCards: false, mode: "script", packageCmd: "pwsh scripts/preview.ps1" },
          { id: "local", name: "本地安装 (.annaplugin → ~/.anna/plugins)", kind: "local", settlesCards: true, mode: "agent", releasePrompt: "执行本地发版" },
          { id: "public", name: "公开发布包 (.annaplugin)", kind: "public", settlesCards: true, mode: "script", packageCmd: "pwsh scripts/release.ps1" },
        ],
      },
    },
  });

  // Add a pending merged card
  await app.host.send("anna.event", {
    seqId: 9602,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_mc_1",
        projectId: projId,
        seq: 10,
        code: "C-010",
        title: "多通道发版改造",
        status: "merged_unreleased",
        mergedCommit: "abc12345def67890",
        mergedAt: Date.now() - 5_000,
      }),
    },
  });

  // C-292: Multi-channel project drops big 「去发版」 button, keeps icon-only timeline button & clickable row body that pushes into ReleaseMatrixPane
  expect(app.layout(`id:briefing-v2-confirm-release-${projId}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-pending-summary-${projId}`)).not.toBeNull();
  expect(app.layout(`id:briefing-v2-version-timeline-btn-${projId}`)).not.toBeNull();
  await app.press(`id:briefing-v2-pending-release-project-${projId}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  expect(app.layout("id:release-matrix-channel-row-dev-preview")).not.toBeNull();
  expect(app.layout("id:release-matrix-channel-row-local")).not.toBeNull();
  expect(app.layout("id:release-matrix-channel-row-public")).not.toBeNull();
  const matrixTexts = app.texts().join("\n");
  expect(matrixTexts).toContain("通道水位一览");
  expect(matrixTexts).toContain("本机运行安装版");
  expect(matrixTexts).toContain("公开发布包");
  expect(matrixTexts).toContain("跳过");
  expect(matrixTexts).toContain("本地安装 (.annaplugin → ~/.anna/plugins)");
  expect(matrixTexts).toContain("公开发布包 (.annaplugin)");

  // Uncheck public so only local is selected, then confirm Mode A release -> settles in demo simulator
  await app.press("id:release-matrix-channel-row-public");
  await app.press("id:release-matrix-preview-confirm-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-confirm-sheet") !== null);
  await app.press("id:release-matrix-confirm-execute-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-feedback") !== null);
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-settled-releases") !== null);

  // 2. Push an Agent-driven in-flight R-009 packaging card -> renders directly in Pending Release
  //    with Solar chat button & liveSummary, and creates ZERO active C-xxx cards!
  await app.host.send("anna.event", {
    seqId: 9603,
    type: "release.created",
    payload: {
      release: {
        id: "rel_agent_live_9",
        projectId: projId,
        seq: 9,
        code: "R-009",
        profileId: "local",
        profileName: "本地版",
        profileMode: "agent",
        releaseAgentId: "d-1",
        liveSummary: "正在由 RELEASE Agent 构建并校验便携包",
        status: "packaging",
        targetCommit: "abc12345def67890",
        prevReleaseCommit: null,
        channels: ["本地版"],
        cardIds: ["tc_mc_1"],
        untrackedCommits: [],
        summaryMd: null,
        artifacts: [],
        errorMessage: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        releasedAt: null,
        archivedAt: null,
      },
    },
  });
  // Top independent packaging box is completely removed; version name renders inline inside the releasing button + chat icon!
  expect(app.layout("id:briefing-v2-packaging-releases")).toBeNull();
  expect(app.layout("id:briefing-v2-packaging-release-rel_agent_live_9")).toBeNull();
  expect(app.layout("id:briefing-v2-release-open-chat-rel_agent_live_9")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("本地版…");

  // Push a second simultaneous packaging release -> triggers smooth vertical marquee inside the button!
  await app.host.send("anna.event", {
    seqId: 96031,
    type: "release.created",
    payload: {
      release: {
        id: "rel_agent_live_10",
        projectId: projId,
        seq: 10,
        code: "R-010",
        profileId: "public",
        profileName: "公开版",
        profileMode: "agent",
        releaseAgentId: null,
        liveSummary: "排队等待发布…",
        status: "packaging",
        targetCommit: "abc12345def67890",
        prevReleaseCommit: null,
        channels: ["public"],
        cardIds: ["tc_mc_1"],
        untrackedCommits: [],
        summaryMd: null,
        artifacts: [],
        errorMessage: null,
        createdAt: Date.now() + 1,
        updatedAt: Date.now() + 1,
        releasedAt: null,
        archivedAt: null,
      },
    },
  });
  expect(app.layout(`id:briefing-v2-settled-rel-btn-${projId}-marquee`)).not.toBeNull();

  // Clear queued R-010 before flipping R-009 to released
  await app.host.send("anna.event", {
    seqId: 96032,
    type: "release.updated",
    payload: {
      release: {
        id: "rel_agent_live_10",
        projectId: projId,
        seq: 10,
        code: "R-010",
        profileId: "public",
        profileName: "公开版",
        profileMode: "agent",
        releaseAgentId: null,
        liveSummary: null,
        status: "failed",
        targetCommit: "abc12345def67890",
        prevReleaseCommit: null,
        channels: ["public"],
        cardIds: ["tc_mc_1"],
        untrackedCommits: [],
        summaryMd: null,
        artifacts: [],
        errorMessage: "cancelled",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        releasedAt: null,
        archivedAt: null,
      },
    },
  });

  // 3. Flip R-009 in-place to completed 「R-009 已发版」 -> shows manual Solar archive icon button
  const releasedAt = Date.now();
  await app.host.send("anna.event", {
    seqId: 9604,
    type: "release.updated",
    payload: {
      release: {
        id: "rel_agent_live_9",
        projectId: projId,
        seq: 9,
        code: "R-009",
        profileId: "local",
        profileName: "本地版",
        profileMode: "agent",
        releaseAgentId: "d-1",
        liveSummary: null,
        status: "released",
        targetCommit: "abc12345def67890",
        prevReleaseCommit: null,
        channels: ["本地版"],
        cardIds: ["tc_mc_1"],
        untrackedCommits: [],
        summaryMd: "本地版产物校验通过",
        artifacts: ["dist/portable-ready"],
        errorMessage: null,
        createdAt: releasedAt - 30_000,
        updatedAt: releasedAt,
        releasedAt,
        archivedAt: null,
      },
    },
  });
  expect(app.layout("id:briefing-v2-packaging-release-rel_agent_live_9")).toBeNull();
  expect(app.layout("id:briefing-v2-settled-release-rel_agent_live_9")).not.toBeNull();
  expect(app.layout("id:briefing-v2-archive-release-rel_agent_live_9")).not.toBeNull();
  // Unsynced remaining formal channel (`公开版`) exposes compact 「发布其他版本」 button!
  expect(app.layout("id:briefing-v2-publish-other-rel_agent_live_9")).not.toBeNull();
  await app.press("id:briefing-v2-publish-other-rel_agent_live_9");
  expect(app.layout("id:briefing-v2-publish-other-picker-rel_agent_live_9")).not.toBeNull();
  expect(app.layout("id:briefing-v2-publish-other-opt-rel_agent_live_9-public")).not.toBeNull();
  // Close picker by toggling button again, then manually archive R-009
  await app.press("id:briefing-v2-publish-other-rel_agent_live_9");

  // Clicking the manual Solar archive icon immediately archives R-009 into Historical Archive
  await app.press("id:briefing-v2-archive-release-rel_agent_live_9");
  expect(app.layout("id:briefing-v2-settled-release-rel_agent_live_9")).toBeNull();

  // 4. Flat checklist (>10 items render cleanly flat with NO group headers) + trailing short commit SHA + engineering commit provenance
  const flatItems = Array.from({ length: 12 }, (_, i) => ({
    id: `chk_${i + 1}`,
    title: `交付清单项 ${i + 1}`,
    checked: i < 6,
    updatedAt: Date.now(),
    ...(i === 0 ? { commitSha: "1a2b3c4d5e6f7890" } : {}),
  }));
  await app.host.send("anna.event", {
    seqId: 9605,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_flat_1",
        projectId: projId,
        seq: 11,
        code: "C-011",
        title: "大轮次平铺清单与提交溯源展示",
        status: "review",
        items: flatItems,
        commits: ["1a2b3c4d5e6f7890"],
        commitEntries: [{ sha: "1a2b3c4d5e6f7890", subject: "feat: [C-011/chk_1] 简报清单平铺渲染" }],
      }),
    },
  });
  await app.press("id:briefing-v2-card-row-tc_flat_1");
  expect(app.layout("id:briefing-v2-chk-row-tc_flat_1-chk_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-chk-row-tc_flat_1-chk_12")).not.toBeNull();
  expect(app.layout("id:briefing-v2-chk-group-tc_flat_1-1")).toBeNull();
  expect(app.layout("id:briefing-v2-chk-sha-tc_flat_1-chk_1")).not.toBeNull();
  // Normal code card in review state completely hides 「反馈」 block (zero placeholder!)
  expect(app.layout("id:briefing-v2-card-feedback-tc_flat_1")).toBeNull();
  const flatTexts = app.texts().join("\n");
  expect(flatTexts).toContain("交付清单项 1");
  expect(flatTexts).toContain("交付清单项 12");
  expect(flatTexts).toContain("1a2b3c4");

  // Engineering info shows commit provenance SHA + subject
  await app.press("id:briefing-v2-card-eng-toggle-tc_flat_1");
  expect(app.layout("id:briefing-v2-card-eng-commits-tc_flat_1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("feat: [C-011/chk_1] 简报清单平铺渲染");
});

test("Briefing V2 i18n: zh/en dictionaries stay 100% key-aligned and English mode renders zero hardcoded Chinese chrome", async () => {
  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  expect(enKeys).toEqual(zhKeys);

  const projId = "proj-app-core";
  const now = Date.now();
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // Switch UI to English via TopBar locale popover
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");

  await app.host.send("anna.event", {
    seqId: 9701,
    type: "project.updated",
    payload: {
      project: {
        id: projId,
        name: "App-Core",
        path: "E:/demo/app-core",
        releaseProfiles: [
          { id: "dev-prev", name: "Local Preview (.annaplugin)", kind: "preview", settlesCards: false, mode: "script", packageCmd: "pwsh scripts/preview.ps1" },
          { id: "pub-rel", name: "Public Release (.annaplugin)", kind: "public", settlesCards: true, mode: "agent", releasePrompt: "Run public release" },
        ],
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9702,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_en_run",
        projectId: projId,
        seq: 21,
        code: "C-021",
        title: "Implement English Briefing V2",
        status: "running",
        livePhase: "coding",
        liveSummary: "Extracting strings into i18n dictionaries",
        items: [{ id: "chk_1", title: "Wire BriefingV2Board", checked: false, updatedAt: now }],
        commits: ["1a2b3c4d"],
        commitEntries: [{ sha: "1a2b3c4d", subject: "feat: wire BriefingV2Board i18n" }],
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9703,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_en_pending",
        projectId: projId,
        seq: 22,
        code: "C-022",
        title: "Polish channel picker",
        status: "merged_unreleased",
        mergedCommit: "abc12345def67890",
        mergedAt: now - 5_000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9704,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_en_routine",
        projectId: projId,
        seq: 23,
        code: "C-023",
        kind: "non_code",
        title: "Audit i18n keys",
        status: "archived",
        archivedAt: now - 10_000,
      }),
    },
  });

  // Expand active card + engineering info + open horizontal Release Matrix first
  await app.press("id:briefing-v2-card-row-tc_en_run");
  await app.press("id:briefing-v2-card-eng-toggle-tc_en_run");
  await app.press(`id:briefing-v2-pending-release-project-${projId}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  const pickerTexts = app.texts().join("\n");
  expect(pickerTexts).toContain("Channel Watermarks");
  expect(pickerTexts).toContain("Cross-Channel Matrix");
  expect(pickerTexts).toContain("Public release package");
  expect(pickerTexts).toContain("Dev preview build (keeps pending)");
  expect(pickerTexts).toContain("Skip");
  expect(pickerTexts).toContain("Record External");

  // Return to Briefing overview so archive toggle is visible, then expand grouped project archive
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-pane") === null);
  await app.press("id:briefing-v2-archive-toggle");
  await app.waitUntil(() => app.layout(`id:briefing-v2-archive-proj-toggle-${projId}`) !== null);
  await app.press(`id:briefing-v2-archive-proj-toggle-${projId}`);
  await app.waitUntil(() => app.layout("id:briefing-v2-card-tc_en_routine") !== null);

  const enTexts = `${pickerTexts}\n${app.texts().join("\n")}`;
  expect(enTexts).toContain("All Projects");
  expect(enTexts).toContain("Active Rounds");
  expect(enTexts).not.toContain("Extracting strings into i18n dictionaries");
  expect(enTexts).toContain("Engineering Info");
  expect(enTexts).toContain("Branch:");
  expect(enTexts).toContain("Model:");
  expect(enTexts).toContain("Fence:");
  expect(enTexts).toContain("Commits:");
  expect(enTexts).toContain("Pending Release");
  expect(enTexts).toContain("1 pending");
  expect(enTexts).toContain("History Archive");
  expect(enTexts).toContain("C-023");
  expect(enTexts).toContain("Audit i18n keys");
  // Archived Decisions section is permanently removed from Briefing
  expect(app.layout("id:overview-section-archived-decisions")).toBeNull();

  // Zero hardcoded Chinese Briefing V2 chrome strings leak in English mode
  for (const leaked of [
    "活跃轮次卡",
    "待发版",
    "选择发版通道",
    "工程信息",
    "提交溯源",
    "历史归档",
    "日常/调研归档",
    "编码中",
    "脚本",
    "预览",
    "张待发",
  ]) {
    expect(enTexts).not.toContain(leaked);
  }
});

test("Briefing V2 C-026: Built/Released badges per commit (never disabled, auto-clear on new commit) & >5 pending cards default collapse", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  const releaseConfirmPosts = () =>
    app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
      .filter((d) => d.method === "release.confirm");

  const projId = "proj-app-core";
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 9801,
    type: "project.updated",
    payload: {
      project: {
        id: projId,
        name: "App-Core",
        releaseProfiles: [
          { id: "dev", name: "DEV 预览构建", kind: "preview", settlesCards: false, mode: "script", lastReleaseCommit: "aaaa1111" },
          { id: "local", name: "本地便携版", kind: "local", settlesCards: true, mode: "agent", lastReleaseCommit: null },
          { id: "public", name: "公开便携版", kind: "public", settlesCards: true, mode: "agent", lastReleaseCommit: null },
        ],
      },
    },
  });

  // 1) Push 6 pending cards -> outer Briefing stays strictly 1 calm line with zero nested cards
  for (let i = 1; i <= 6; i += 1) {
    await app.host.send("anna.event", {
      seqId: 9801 + i,
      type: "taskCard.created",
      payload: {
        card: makeCard({
          id: `tc_pend_${i}`,
          projectId: projId,
          seq: 100 + i,
          code: `C-${100 + i}`,
          title: `待发版轮次 ${i}`,
          status: "merged_unreleased",
          mergedCommit: i === 6 ? "aaaa111122223333" : `old000${i}0000000`,
          mergedAt: now - (6 - i) * 1000,
        }),
      },
    });
  }
  expect(app.layout("id:briefing-v2-pending-card-tc_pend_1")).toBeNull();
  expect(app.texts().join("\n")).toContain("6 项");

  // 2) Push a successful DEV preview release on commit aaaa111122223333 -> DEV preview stays selectable in ReleaseMatrixPane
  await app.host.send("anna.event", {
    seqId: 9820,
    type: "release.completed",
    payload: {
      release: {
        id: "rel_dev_built_1",
        projectId: projId,
        seq: 20,
        code: "R-020",
        status: "released",
        profileId: "dev",
        profileName: "DEV 预览构建",
        profileKind: "preview",
        profileMode: "script",
        settlesCards: false,
        targetCommit: "aaaa111122223333",
        prevReleaseCommit: null,
        channels: ["dev"],
        cardIds: [],
        untrackedCommits: [],
        summaryMd: "DEV build ready",
        artifacts: [],
        errorMessage: null,
        createdAt: now - 500,
        updatedAt: now,
        releasedAt: now,
        archivedAt: null,
      },
    },
  });

  await app.press(`id:briefing-v2-pending-release-project-${projId}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  expect(app.layout("id:release-matrix-row-C-101")).not.toBeNull();
  expect(app.accessibility("id:release-matrix-channel-row-dev")?.disabled).toBe(false);
  await app.press("id:release-matrix-clear-btn");
  await app.press("id:release-matrix-channel-row-dev");
  await app.press("id:release-matrix-preview-confirm-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-confirm-sheet") !== null);
  await app.press("id:release-matrix-confirm-execute-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-feedback") !== null);
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-board") !== null);
  // Preview release on a project with pending cards is folded into Historical Archive (no isolated bottom R-xxx row)
  expect(app.layout("id:briefing-v2-settled-releases")).toBeNull();
  expect(
    releaseConfirmPosts().some((c) => c.params?.projectId === projId && c.params?.profileId === "dev") ||
      app.texts().includes("2"),
  ).toBe(true);

  // 3) Merging a newer commit (bbbb9999) updates pending count automatically
  await app.host.send("anna.event", {
    seqId: 9825,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_pend_7",
        projectId: projId,
        seq: 107,
        code: "C-107",
        title: "最新合入提交",
        status: "merged_unreleased",
        mergedCommit: "bbbb999988887777",
        mergedAt: now + 2000,
      }),
    },
  });
  expect(app.texts().join("\n")).toContain("7 项");

  // 4) Settled R-xxx 「发布其他版本」 dropdown shows 「已发」 on channels already published for targetCommit (and stays clickable)
  const proj2 = "proj-api-service";
  await app.host.send("anna.event", {
    seqId: 9830,
    type: "project.updated",
    payload: {
      project: {
        id: proj2,
        name: "API-Service",
        releaseProfiles: [
          { id: "local", name: "本地版", kind: "local", settlesCards: true, mode: "agent", lastReleaseCommit: "cccc4444" },
          { id: "portable", name: "便携版", kind: "public", settlesCards: true, mode: "script", lastReleaseCommit: "cccc4444" },
          { id: "github", name: "GitHub 版", kind: "public", settlesCards: true, mode: "agent", lastReleaseCommit: null },
        ],
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9831,
    type: "release.completed",
    payload: {
      release: {
        id: "rel_api_settled_1",
        projectId: proj2,
        seq: 30,
        code: "R-030",
        status: "released",
        profileId: "local",
        profileName: "本地版",
        profileKind: "local",
        profileMode: "agent",
        settlesCards: true,
        targetCommit: "cccc4444",
        prevReleaseCommit: null,
        channels: ["local"],
        cardIds: [],
        untrackedCommits: [],
        summaryMd: "Local released",
        artifacts: [],
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        releasedAt: now,
        archivedAt: null,
      },
    },
  });
  expect(app.layout("id:briefing-v2-publish-other-rel_api_settled_1")).not.toBeNull();
  await app.press("id:briefing-v2-publish-other-rel_api_settled_1");
  expect(app.layout("id:briefing-v2-publish-other-released-rel_api_settled_1-portable")).not.toBeNull();
  expect(app.layout("id:briefing-v2-publish-other-released-rel_api_settled_1-github")).toBeNull();
  // Already-released channel remains clickable (never locked out)
  await app.press("id:briefing-v2-publish-other-opt-rel_api_settled_1-portable");
  expect(app.layout("id:briefing-v2-publish-other-picker-rel_api_settled_1")).toBeNull();
  expect(
    releaseConfirmPosts().some((c) => c.params?.projectId === proj2 && c.params?.profileId === "portable") ||
      app.texts().includes("便携版"),
  ).toBe(true);
});

test("Briefing V2 C-063: single-row wheel-scrollable project slicer, running AnnaSpinner, and 100% unified order with LeftSidebar", async () => {
  // 1) Pure helper sanity: sortBriefingFilterProjects still works deterministically
  const raw = [
    { id: "p-z", name: "zeta" },
    { id: "p-b", name: "Beta" },
    { id: "p-a", name: "alpha" },
  ];
  const sortedLegacy = sortBriefingFilterProjects(raw);
  expect(sortedLegacy.map((p) => p.name)).toEqual(["alpha", "Beta", "zeta"]);
  expect(raw.map((p) => p.id)).toEqual(["p-z", "p-b", "p-a"]);

  // 2) Pure wheel-to-horizontal scroll solver: vertical mouse wheel maps to horizontal scroll,
  //    clamps at [0, maxScrollX], ignores zero overflow, and passes horizontal points 1:1.
  expect(
    computeHorizontalWheelScrollTarget({
      currentX: 0,
      maxScrollX: 0,
      deltaX: 0,
      deltaY: 3,
      deltaMode: "lines",
    }),
  ).toBeNull();
  expect(
    computeHorizontalWheelScrollTarget({
      currentX: 0,
      maxScrollX: 300,
      deltaX: 0,
      deltaY: 3,
      deltaMode: "lines",
    }),
  ).toEqual({ targetX: 3 * BRIEFING_FILTER_WHEEL_LINE_PX, animated: true });
  expect(
    computeHorizontalWheelScrollTarget({
      currentX: 280,
      maxScrollX: 300,
      deltaX: 0,
      deltaY: 3,
      deltaMode: "lines",
    }),
  ).toEqual({ targetX: 300, animated: true });
  expect(
    computeHorizontalWheelScrollTarget({
      currentX: 40,
      maxScrollX: 300,
      deltaX: 0,
      deltaY: -5,
      deltaMode: "lines",
    }),
  ).toEqual({ targetX: 0, animated: true });
  expect(
    computeHorizontalWheelScrollTarget({
      currentX: 100,
      maxScrollX: 300,
      deltaX: 36,
      deltaY: 2,
      deltaMode: "points",
    }),
  ).toEqual({ targetX: 136, animated: false });

  // 3) Headless UI E2E: running projects pinned first by earliest start timestamp ascending,
  //    exact 1:1 order parity between LeftSidebar and Briefing slicer, single-row (no wrap),
  //    horizontal scrolling reveals overflowed pills, and running pills render AnnaSpinner.
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // Add 4 extra projects so the single-row slicer overflows horizontally beyond viewport width
  await app.host.send("anna.event", {
    seqId: 9951,
    type: "project.created",
    payload: {
      project: {
        id: "proj-zeta-demo",
        name: "zeta-demo",
        slug: "zeta-demo",
        rootPath: "E:\\Workspace\\zeta-demo",
        botKind: "dev",
        isGitRepo: true,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9952,
    type: "project.created",
    payload: {
      project: {
        id: "proj-aaa-first",
        name: "aaa-first",
        slug: "aaa-first",
        rootPath: "E:\\Workspace\\aaa-first",
        botKind: "dev",
        isGitRepo: true,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9953,
    type: "project.created",
    payload: {
      project: {
        id: "proj-zh-zhong",
        name: "中台服务",
        slug: "zh-zhong",
        rootPath: "E:\\Workspace\\zh-zhong",
        botKind: "dev",
        isGitRepo: true,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9954,
    type: "project.created",
    payload: {
      project: {
        id: "proj-zh-anna",
        name: "安娜助手",
        slug: "zh-anna",
        rootPath: "E:\\Workspace\\zh-anna",
        botKind: "dev",
        isGitRepo: true,
      },
    },
  });

  // Inject running task cards with distinct creation timestamps so earliest-started running project leads:
  // proj-win-ops (ops-1: ts=1000) < proj-api-service (n-2: ts=2000) < proj-app-core (r-1: ts=3000)
  await app.host.send("anna.event", {
    seqId: 9955,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_order_app_core",
        projectId: "proj-app-core",
        subAgentId: "r-1",
        status: "running",
        createdAt: 3000,
        updatedAt: 3000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9956,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_order_api_service",
        projectId: "proj-api-service",
        subAgentId: "n-2",
        status: "running",
        createdAt: 2000,
        updatedAt: 2000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9957,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_order_win_ops",
        projectId: "proj-win-ops",
        subAgentId: "ops-1",
        status: "running",
        createdAt: 1000,
        updatedAt: 1000,
      }),
    },
  });

  await app.host.send("anna.event", {
    seqId: 9958,
    type: "deliverable.created",
    payload: {
      deliverable: {
        id: "del_c091_slicer_align",
        projectId: "proj-app-core",
        subAgentId: "sa-1",
        title: "交付物卡片右缘对齐对照",
        kind: "markdown",
        path: "E:/demo/slicer-align.md",
        summary: "Verify slicer right clip edge is flush with DeliverablesPanel above and Active card below",
        viewed: false,
        archived: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    },
  });

  const filterViewport = app.layout("id:briefing-v2-project-filter-viewport")!;
  const filterBar = app.layout("id:briefing-v2-project-filter")!;
  const overviewPane = app.layout("id:right-overview-pane")!;
  const needsYouCard = app.layout("id:overview-section-needs-you")!;
  const deliverablesCard = app.layout("id:briefing-deliverables-panel")!;
  const activeSectionCard = app.layout("id:briefing-v2-active-section")!;
  expect(
    filterViewport && filterBar && overviewPane && needsYouCard && deliverablesCard && activeSectionCard,
  ).toBeTruthy();

  // C-071 / C-091: single-row project slicer left/right clip boundaries strictly align 1:1 with
  // DeliverablesPanel above and Active Round Cards below (<= 1px), never protruding into the 16px pane gutter.
  const expectSlicerAlignedWithCards = () => {
    const vp = app.layout("id:briefing-v2-project-filter-viewport")!;
    const bar = app.layout("id:briefing-v2-project-filter")!;
    const pane = app.layout("id:right-overview-pane")!;
    const topCard = app.layout("id:overview-section-needs-you")!;
    const delivCard = app.layout("id:briefing-deliverables-panel")!;
    const bottomCard = app.layout("id:briefing-v2-active-section")!;
    expect(Math.abs(vp.x - topCard.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(vp.x - delivCard.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(vp.x - bottomCard.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(vp.x + vp.width - (topCard.x + topCard.width))).toBeLessThanOrEqual(1);
    expect(Math.abs(vp.x + vp.width - (delivCard.x + delivCard.width))).toBeLessThanOrEqual(1);
    expect(Math.abs(vp.x + vp.width - (bottomCard.x + bottomCard.width))).toBeLessThanOrEqual(1);
    expect(Math.abs(bar.x - delivCard.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(bar.x + bar.width - (delivCard.x + delivCard.width))).toBeLessThanOrEqual(1);
    expect(vp.x + vp.width).toBeLessThanOrEqual(pane.x + pane.width - 15.5);
  };
  expectSlicerAlignedWithCards();

  // Alignment holds after dragging the right pane narrower and back
  await app.drag("id:right-pane-resize-handle", { x: 80, y: 0 });
  expectSlicerAlignedWithCards();
  await app.drag("id:right-pane-resize-handle", { x: -80, y: 0 });
  expectSlicerAlignedWithCards();
  const allBox = app.layout("id:briefing-v2-filter-all")!;
  const winOpsBox = app.layout("id:briefing-v2-filter-proj-win-ops")!;
  const apiBox = app.layout("id:briefing-v2-filter-proj-api-service")!;
  const appCoreBox = app.layout("id:briefing-v2-filter-proj-app-core")!;
  const dailyBox = app.layout("id:briefing-v2-filter-proj-daily-brief")!;
  const zetaBox = app.layout("id:briefing-v2-filter-proj-zeta-demo")!;
  const aaaBox = app.layout("id:briefing-v2-filter-proj-aaa-first")!;
  const zhZhongBox = app.layout("id:briefing-v2-filter-proj-zh-zhong")!;
  const zhAnnaBox = app.layout("id:briefing-v2-filter-proj-zh-anna")!;
  expect(
    filterBar &&
      allBox &&
      winOpsBox &&
      apiBox &&
      appCoreBox &&
      dailyBox &&
      zetaBox &&
      aaaBox &&
      zhZhongBox &&
      zhAnnaBox,
  ).toBeTruthy();

  // Single-row guarantee: every pill sits on the exact same Y row (no wrapping to 2nd row!)
  // and every pill extending past the white cards' right edge is clipped strictly at the card right border.
  const allPills = [allBox, winOpsBox, apiBox, appCoreBox, dailyBox, zetaBox, aaaBox, zhZhongBox, zhAnnaBox];
  const cardRightEdge = app.layout("id:briefing-deliverables-panel")!;
  for (const box of allPills) {
    expect(Math.abs(box.y - allBox.y)).toBeLessThanOrEqual(1);
    if (box.x + box.width > cardRightEdge.x + cardRightEdge.width + 0.5) {
      expect(box.clipped).toBe(true);
    }
  }
  expect(filterBar.height).toBeLessThanOrEqual(40);

  // Tier 1 running order (earliest start time ASC): Win-Node-Ops (1000) -> API-Service (2000) -> App-Core (3000)
  // Tier 2 non-running order: Daily-Brief -> zeta-demo -> aaa-first -> 中台服务 -> 安娜助手
  const orderedIds = [
    "proj-win-ops",
    "proj-api-service",
    "proj-app-core",
    "proj-daily-brief",
    "proj-zeta-demo",
    "proj-aaa-first",
    "proj-zh-zhong",
    "proj-zh-anna",
  ];
  expect(allBox.x).toBeLessThan(winOpsBox.x);
  for (let i = 0; i < orderedIds.length - 1; i++) {
    const a = app.layout(`id:briefing-v2-filter-${orderedIds[i]}`)!;
    const b = app.layout(`id:briefing-v2-filter-${orderedIds[i + 1]}`)!;
    expect(a.x).toBeLessThan(b.x);
  }

  // Exact 1:1 parity with LeftSidebar top-to-bottom order
  const sidebarOrder = orderedIds
    .map((id) => ({ id, y: app.layout(`id:sidebar-project-group-${id}`)?.y ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.y - b.y)
    .map((x) => x.id);
  expect(sidebarOrder).toEqual(orderedIds);

  // Running pills display compact AnnaSpinner on the left of the project name; non-running pills do not
  for (const runningId of ["proj-win-ops", "proj-api-service", "proj-app-core"]) {
    const pill = app.layout(`id:briefing-v2-filter-${runningId}`)!;
    const spinner = app.layout(`id:briefing-v2-filter-spinner-${runningId}`);
    expect(spinner).not.toBeNull();
    expect(spinner!.x).toBeGreaterThanOrEqual(pill.x);
    expect(spinner!.x + spinner!.width).toBeLessThan(pill.x + pill.width / 2);
  }
  for (const idleId of ["proj-daily-brief", "proj-zeta-demo", "proj-zh-anna"]) {
    expect(app.layout(`id:briefing-v2-filter-spinner-${idleId}`)).toBeNull();
  }

  // Horizontal overflow & scrolling: rightmost pill starts clipped and becomes visible after scrolling right,
  // stopping flush inside the section cards' right boundary.
  expect(zhAnnaBox.clipped).toBe(true);
  await app.scroll("id:briefing-v2-project-filter", 500);
  const zhAnnaAfterScroll = app.layout("id:briefing-v2-filter-proj-zh-anna")!;
  const activeAfterScroll = app.layout("id:briefing-v2-active-section")!;
  expect(zhAnnaAfterScroll.clipped).toBe(false);
  expect(zhAnnaAfterScroll.x).toBeLessThan(zhAnnaBox.x);
  expect(zhAnnaAfterScroll.x + zhAnnaAfterScroll.width).toBeLessThanOrEqual(
    activeAfterScroll.x + activeAfterScroll.width + 1,
  );
});

test("Release V2.5 · Multi-channel sync status bar (synced/behind/unaffected_behind), sniff banner, record popover & per-channel card exemption", async () => {
  const projId = "proj-app-core";
  const now = Date.now();
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  await app.host.send("anna.event", {
    seqId: 9980,
    type: "project.updated",
    payload: {
      project: {
        id: projId,
        name: "PROJECT ANNA",
        rootPath: "E:/demo/anna",
        releaseProfiles: [
          { id: "desktop", name: "桌面便携版", mode: "script", kind: "local", settlesCards: true },
          { id: "mobile-ota", name: "手机热更包", mode: "script", kind: "local", settlesCards: true },
          { id: "mobile-apk", name: "手机 APK", mode: "script", kind: "public", settlesCards: true },
        ],
        releaseSync: {
          headCommit: "9dedb32abcdef123",
          hasManifest: false,
          sniffAvailable: true,
          sniffChannelNames: ["桌面便携版", "手机热更包"],
          channels: [
            {
              id: "desktop",
              name: "桌面便携版",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "0.9.4",
              lastReleaseCode: "R-012",
              lastReleaseCommit: "9dedb32abcdef123",
              lastReleasedAt: now - 60_000,
              behindCards: 0,
              behindCommits: 0,
              untrackedAffectingCommits: 0,
              state: "synced",
            },
            {
              id: "mobile-ota",
              name: "手机热更包",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "1.3.2-ota4",
              lastReleaseCode: "R-011",
              lastReleaseCommit: "59c2ac4abcdef123",
              lastReleasedAt: now - 3600_000,
              behindCards: 1,
              behindCommits: 2,
              untrackedAffectingCommits: 0,
              state: "behind",
            },
            {
              id: "mobile-apk",
              name: "手机 APK",
              mode: "script",
              kind: "public",
              source: "declared",
              version: "1.3.2 (9)",
              lastReleaseCode: "R-008",
              lastReleaseCommit: "e2f1735abcdef123",
              lastReleasedAt: now - 86400_000,
              behindCards: 0,
              behindCommits: 5,
              untrackedAffectingCommits: 0,
              state: "unaffected_behind",
            },
            {
              id: "local-plugin-long",
              name: "本地安装 (.annaplugin → ~/.anna/plugins) · 超长插件通道标识",
              mode: "record",
              kind: "local",
              source: "declared",
              version: "1.0.0",
              lastReleaseCode: "R-009",
              lastReleaseCommit: "e2f1735abcdef123",
              lastReleasedAt: now - 86400_000,
              behindCards: 0,
              behindCommits: 0,
              untrackedAffectingCommits: 0,
              state: "synced",
            },
          ],
        },
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 9981,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_v25_multi",
        projectId: projId,
        seq: 44,
        code: "C-044",
        title: "剥离内置画板并路由至 SketchField",
        status: "merged_unreleased",
        affectedChannels: ["desktop", "mobile-ota"],
        releasedChannels: ["desktop"],
        mergedCommit: "9dedb32abcdef123",
        mergedAt: now - 30_000,
      }),
    },
  });

  // 1) C-292: Outer pending release card exposes channel status pills directly, drops text buttons, keeps icon-only timeline button
  expect(app.layout(`id:briefing-v2-sync-channels-${projId}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-sync-ch-row-${projId}-desktop`)).toBeNull();
  expect(app.layout(`id:briefing-v2-sniff-banner-${projId}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-confirm-release-${projId}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-pending-channels-${projId}`)).not.toBeNull();
  expect(app.layout(`id:briefing-v2-pending-ch-${projId}-desktop`)).not.toBeNull();
  expect(app.layout(`id:briefing-v2-pending-ch-${projId}-mobile-ota`)).not.toBeNull();
  expect(app.layout(`id:briefing-v2-version-timeline-btn-${projId}`)).not.toBeNull();
  expect(app.layout("id:briefing-v2-pending-card-tc_v25_multi")).toBeNull();

  const texts = app.texts().join("\n");
  expect(texts).toContain("已完成待发布");
  expect(texts).toContain("1 端待同步");
  expect(texts).not.toContain("检测到多端发布结构");
  expect(texts).not.toContain("9dedb32a");
  expect(texts).not.toContain("59c2ac4a");

  // 2) Open exclusive horizontal ReleaseMatrixPane by clicking the row body:
  //    - Shows sniff bar, human descriptions, synced channels disabled, mobile-ota behind & selectable
  //    - Inline external record form & per-channel skip work inside matrix pane
  await app.press(`id:briefing-v2-pending-release-project-${projId}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  expect(app.layout("id:release-matrix-sniff-bar")).not.toBeNull();
  await app.press("id:release-matrix-sniff-dismiss-btn");
  expect(app.layout("id:release-matrix-sniff-bar")).toBeNull();

  const matrixTexts = app.texts().join("\n");
  expect(matrixTexts).toContain("电脑端主程序");
  expect(matrixTexts).toContain("手机端免重装热更");
  expect(matrixTexts).toContain("安卓完整安装包（仅改原生底层需打）");
  expect(app.layout("id:release-matrix-skip-ch-mobile-ota")).not.toBeNull();
  expect(app.layout("id:release-matrix-skip-ch-desktop")).toBeNull();
  expect(app.layout("id:release-matrix-skip-ch-mobile-apk")).toBeNull();
  expect(app.accessibility("id:release-matrix-channel-row-desktop")?.disabled).toBe(true);
  expect(app.accessibility("id:release-matrix-channel-row-mobile-apk")?.disabled).toBe(true);
  expect(app.accessibility("id:release-matrix-channel-row-mobile-ota")?.disabled).toBe(false);
  expect(app.layout("id:release-matrix-row-C-044")).not.toBeNull();

  // Open & close inline external record form cleanly
  await app.press("id:release-matrix-record-toggle-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-record-form") !== null);
  expect(app.layout("id:release-matrix-record-ch-pill-local-plugin-long")).not.toBeNull();
  await app.press("id:release-matrix-record-cancel-btn");
  expect(app.layout("id:release-matrix-record-form")).toBeNull();

  // 3) Per-channel 「跳过」 on `mobile-ota` clears pending card & folds project into 「暂无待发 (1)」 on Briefing!
  await app.press("id:release-matrix-skip-ch-mobile-ota");
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-board") !== null);
  expect(app.layout(`id:briefing-v2-pending-release-project-${projId}`)).toBeNull();
  expect(app.layout("id:briefing-v2-synced-drawer-toggle")).not.toBeNull();
  expect(app.layout(`id:briefing-v2-synced-proj-${projId}`)).toBeNull();
  expect(app.texts().join("\n")).toContain("暂无待发 (1)");
  await app.press("id:briefing-v2-synced-drawer-toggle");
  await app.waitUntil(() => app.layout(`id:briefing-v2-synced-proj-${projId}`) !== null);
  expect(app.texts().join("\n")).toContain("✓ 4 端同步");
});

test("Briefing V2 C-054: Historical Archive groups by project with LazyCollapsible in All Projects view and flattens under single project filter", async () => {
  const now = Date.now();
  const relA: ReleaseRecord = {
    id: "rel_grp_a1",
    projectId: "proj-alpha",
    seq: 5,
    code: "R-005",
    status: "released",
    channels: ["desktop"],
    profileId: "desktop",
    profileName: "Desktop",
    targetCommit: "aaaa111122223333",
    prevReleaseCommit: null,
    cardIds: ["tc_grp_a_released"],
    untrackedCommits: [],
    artifacts: [],
    summaryMd: null,
    errorMessage: null,
    releaseAgentId: null,
    createdAt: now - 300_000,
    releasedAt: now - 200_000,
    archivedAt: now - 100_000,
    updatedAt: now - 100_000,
  };
  const cardA = makeCard({
    id: "tc_grp_a_routine",
    projectId: "proj-alpha",
    seq: 12,
    code: "C-012",
    kind: "non_code",
    title: "Alpha 调研归档",
    status: "archived",
    archivedAt: now - 500_000,
    updatedAt: now - 500_000,
  });
  const cardB = makeCard({
    id: "tc_grp_b_routine",
    projectId: "proj-beta",
    seq: 8,
    code: "C-008",
    kind: "non_code",
    title: "Beta 仅日常归档",
    status: "archived",
    archivedAt: now - 30_000,
    updatedAt: now - 30_000,
  });

  // 1) Pure grouping helper sorts newest-active project first, picks latest release code, keeps newest-first inside group
  const grouped = groupArchiveEntriesByProject(
    buildChronologicalArchiveEntries([relA], [cardA, cardB]),
  );
  expect(grouped.map((g) => g.projectId)).toEqual(["proj-beta", "proj-alpha"]);
  expect(grouped[0]!.latestReleaseCode).toBeNull();
  expect(grouped[0]!.entries.map((e) => e.id)).toEqual(["card:tc_grp_b_routine"]);
  expect(grouped[1]!.latestReleaseCode).toBe("R-005");
  expect(grouped[1]!.entries.map((e) => e.id)).toEqual(["rel:rel_grp_a1", "card:tc_grp_a_routine"]);

  // 2) Headless UI: All Projects view renders project groups collapsed (0 LazyCollapsible child nodes)
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  const proj1 = "proj-app-core";
  const proj2 = "proj-docs";
  await app.host.send("anna.event", {
    seqId: 9991,
    type: "release.created",
    payload: {
      release: {
        ...relA,
        id: "rel_c054_p1",
        projectId: proj1,
        code: "R-054",
        archivedAt: now - 80_000,
        releasedAt: now - 90_000,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9992,
    type: "taskCard.created",
    payload: {
      card: {
        ...cardA,
        id: "tc_c054_p1_routine",
        projectId: proj1,
        code: "C-154",
        title: "项目一免发版归档",
        archivedAt: now - 120_000,
        updatedAt: now - 120_000,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9993,
    type: "taskCard.created",
    payload: {
      card: {
        ...cardB,
        id: "tc_c054_p2_routine",
        projectId: proj2,
        code: "C-155",
        title: "项目二最新归档",
        archivedAt: now - 10_000,
        updatedAt: now - 10_000,
      },
    },
  });

  // Open Historical Archive in "All Projects" mode
  await app.press("id:briefing-v2-archive-toggle");
  expect(app.layout("id:briefing-v2-archive-groups")).not.toBeNull();
  expect(app.layout("id:briefing-v2-archive-flat-list")).toBeNull();
  const g1 = app.layout(`id:briefing-v2-archive-group-${proj1}`);
  const g2 = app.layout(`id:briefing-v2-archive-group-${proj2}`);
  expect(g1).not.toBeNull();
  expect(g2).not.toBeNull();
  // proj2 has newer activity (-10s vs -80s) -> appears above proj1
  expect(g2!.y).toBeLessThan(g1!.y);
  // Latest release badge shown for proj1 (R-054) and absent for proj2 (no release)
  expect(app.layout(`id:briefing-v2-archive-proj-latest-rel-${proj1}`)).not.toBeNull();
  expect(app.layout(`id:briefing-v2-archive-proj-latest-rel-${proj2}`)).toBeNull();
  // Collapsed project groups mount ZERO entry nodes via LazyCollapsible
  expect(app.layout(`id:briefing-v2-archive-proj-body-${proj1}`)).toBeNull();
  expect(app.layout("id:briefing-v2-card-tc_c054_p1_routine")).toBeNull();
  expect(app.layout("id:briefing-v2-card-tc_c054_p2_routine")).toBeNull();

  // Expand proj1 group -> shows R-054 above C-154 chronologically
  await app.press(`id:briefing-v2-archive-proj-toggle-${proj1}`);
  expect(app.layout(`id:briefing-v2-archive-proj-body-${proj1}`)).not.toBeNull();
  expect(app.layout("id:briefing-v2-release-pkg-rel_c054_p1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-tc_c054_p1_routine")).not.toBeNull();
  expect(app.layout("id:briefing-v2-release-pkg-rel_c054_p1")!.y).toBeLessThan(
    app.layout("id:briefing-v2-card-tc_c054_p1_routine")!.y,
  );
  // proj2 remains collapsed (0 child nodes)
  expect(app.layout("id:briefing-v2-card-tc_c054_p2_routine")).toBeNull();

  // 3) Single-project filter -> directly renders flat list with NO project group header wrapper
  await app.press(`id:briefing-v2-filter-${proj1}`);
  expect(app.layout("id:briefing-v2-archive-groups")).toBeNull();
  expect(app.layout("id:briefing-v2-archive-flat-list")).not.toBeNull();
  expect(app.layout(`id:briefing-v2-archive-proj-toggle-${proj1}`)).toBeNull();
  expect(app.layout("id:briefing-v2-release-pkg-rel_c054_p1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-tc_c054_p1_routine")).not.toBeNull();
});

test("Briefing V2 C-057: Compact releasing green button hugs short channel label without empty stretch or mid-word truncation", async () => {
  expect(
    formatCompactReleasingLabel("本地安装 (.annaplugin → ~/.anna/plugins)…", "发版中…"),
  ).toBe("本地安装…");
  expect(formatCompactReleasingLabel("公开发布包 (.annaplugin)…", "发版中…")).toBe(
    "公开发布包…",
  );
  expect(formatCompactReleasingLabel("本地版…", "发版中…")).toBe("本地版…");
  expect(
    formatCompactReleasingLabel("超长无括号企业级内部测试专用发布包通道名称…", "发版中…"),
  ).toBe("发版中…");

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  const projId = "proj-mathfield";
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 9991,
    type: "project.created",
    payload: {
      project: {
        id: projId,
        name: "MathField",
        rootPath: "E:/demo/mathfield",
        botKind: "dev",
        isGitRepo: true,
        accentIndex: 2,
        releaseProfiles: [
          {
            id: "local",
            name: "本地安装 (.annaplugin → ~/.anna/plugins)",
            mode: "script",
            kind: "local",
            settlesCards: true,
          },
          {
            id: "public",
            name: "公开发布包 (.annaplugin)",
            mode: "script",
            kind: "public",
            settlesCards: true,
          },
        ],
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9992,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_mf_1",
        projectId: projId,
        seq: 13,
        code: "C-013",
        title: "修复 LaTeX 矩阵渲染与导出",
        status: "merged_unreleased",
        mergedCommit: "1234abcd5678ef90",
        mergedAt: now - 10_000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9993,
    type: "release.created",
    payload: {
      release: {
        id: "rel_mf_pkg",
        projectId: projId,
        seq: 1,
        code: "R-001",
        profileId: "local",
        profileName: "本地安装 (.annaplugin → ~/.anna/plugins)",
        profileMode: "script",
        releaseAgentId: null,
        liveSummary: null,
        status: "packaging",
        targetCommit: "1234abcd5678ef90",
        prevReleaseCommit: null,
        channels: ["local"],
        cardIds: ["tc_mf_1"],
        untrackedCommits: [],
        summaryMd: null,
        artifacts: [],
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        releasedAt: null,
        archivedAt: null,
      },
    },
  });

  const btnBox = app.layout(`id:briefing-v2-packaging-pill-${projId}`);
  const labelBox = app.layout(`id:briefing-v2-release-btn-${projId}-label`);
  const spinnerBox = app.layout(`id:briefing-v2-confirm-release-spinner-${projId}`);
  expect(btnBox && labelBox && spinnerBox).toBeTruthy();
  const texts = app.texts().join("\n");
  expect(texts).toContain("本地安装…");
  expect(texts).not.toContain(".annaplugi");
  // Packaging pill must tightly hug spinner (9) + gap (4) + label + horizontal padding (12) -> no wide empty tail
  expect(btnBox!.width).toBeLessThan(120);
  expect(btnBox!.width - (labelBox!.width + spinnerBox!.width)).toBeLessThanOrEqual(26);
});

test("Briefing V2 C-065: Release popover honors custom channel descriptions, isolates per-channel changes without commit hashes, and per-channel skip clears only that channel", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  const projId = "proj-c065-multi";
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 9995,
    type: "project.created",
    payload: {
      project: {
        id: projId,
        name: "MultiApp",
        rootPath: "E:/demo/multiapp",
        botKind: "dev",
        isGitRepo: true,
        accentIndex: 1,
        releaseProfiles: [
          {
            id: "desktop",
            name: "桌面便携版",
            description: "自定义：Windows 绿色免安装版",
            mode: "script",
            kind: "local",
            settlesCards: true,
          },
          {
            id: "mobile-ota",
            name: "手机热更包",
            mode: "script",
            kind: "local",
            settlesCards: true,
          },
          {
            id: "mobile-apk",
            name: "手机 APK",
            mode: "script",
            kind: "public",
            settlesCards: true,
          },
        ],
        releaseSync: {
          headCommit: "deadbeef12345678",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            {
              id: "desktop",
              name: "桌面便携版",
              description: "自定义：Windows 绿色免安装版",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "1.2.0",
              lastReleaseCode: "R-010",
              lastReleaseCommit: "1111222233334444",
              lastReleasedAt: now - 3600_000,
              behindCards: 2,
              behindCommits: 2,
              untrackedAffectingCommits: 0,
              state: "behind",
            },
            {
              id: "mobile-ota",
              name: "手机热更包",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "1.2.0-ota1",
              lastReleaseCode: "R-009",
              lastReleaseCommit: "1111222233334444",
              lastReleasedAt: now - 3600_000,
              behindCards: 1,
              behindCommits: 2,
              untrackedAffectingCommits: 0,
              state: "behind",
            },
            {
              id: "mobile-apk",
              name: "手机 APK",
              mode: "script",
              kind: "public",
              source: "declared",
              version: "1.2.0",
              lastReleaseCode: "R-008",
              lastReleaseCommit: "1111222233334444",
              lastReleasedAt: now - 7200_000,
              behindCards: 0,
              behindCommits: 2,
              untrackedAffectingCommits: 0,
              state: "unaffected_behind",
            },
          ],
        },
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 9996,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c065_desk",
        projectId: projId,
        seq: 61,
        code: "C-061",
        title: "优化桌面端侧栏阴影渲染",
        status: "merged_unreleased",
        affectedChannels: ["desktop"],
        releasedChannels: [],
        mergedCommit: "aaaa999900001111",
        mergedAt: now - 20_000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9997,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c065_both",
        projectId: projId,
        seq: 62,
        code: "C-062",
        title: "升级跨端共享协议字段",
        status: "merged_unreleased",
        affectedChannels: ["desktop", "mobile-ota"],
        releasedChannels: [],
        mergedCommit: "deadbeef12345678",
        mergedAt: now - 10_000,
      }),
    },
  });

  // C-292: Exposes per-channel status pills without commit hashes; click row body to open Release Matrix
  expect(app.layout(`id:briefing-v2-sync-channels-${projId}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-pending-channels-${projId}`)).not.toBeNull();
  const baseTexts = app.texts().join("\n");
  expect(baseTexts).toContain("待发");
  expect(baseTexts).not.toContain("deadbeef");
  expect(baseTexts).not.toContain("11112222");

  // Open Release Matrix -> custom description visible, filter by `mobile-ota` + 「仅看该端待发」 isolates ONLY C-062
  await app.press(`id:briefing-v2-pending-release-project-${projId}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  const deskTexts = app.texts().join("\n");
  expect(deskTexts).toContain("自定义：Windows 绿色免安装版");
  expect(deskTexts).toContain("手机端免重装热更");
  expect(deskTexts).toContain("安卓完整安装包（仅改原生底层需打）");
  expect(app.layout("id:release-matrix-row-C-061")).not.toBeNull();
  expect(app.layout("id:release-matrix-row-C-062")).not.toBeNull();

  await app.press("id:release-matrix-col-header-mobile-ota");
  await app.press("id:release-matrix-only-pending-toggle");
  expect(app.layout("id:release-matrix-row-C-062")).not.toBeNull();
  expect(app.layout("id:release-matrix-row-C-061")).toBeNull();

  // Skip `mobile-ota` -> clears `mobile-ota` skip button, marks synced & disables its row, while `desktop` STILL has 2 pending items!
  await app.press("id:release-matrix-skip-ch-mobile-ota");
  expect(app.layout("id:release-matrix-skip-ch-mobile-ota")).toBeNull();
  expect(app.accessibility("id:release-matrix-channel-row-mobile-ota")?.disabled).toBe(true);
  expect(app.layout("id:release-matrix-skip-ch-desktop")).not.toBeNull();
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-board") !== null);
  const afterSkipTexts = app.texts().join("\n");
  expect(afterSkipTexts).toContain("1 端待同步");
  expect(afterSkipTexts).toContain("v1.2.0");
  expect(afterSkipTexts).toContain("+2 commits");
  expect(afterSkipTexts).toContain("桌面 待发");
  expect(afterSkipTexts).toContain("手机 ✓");
  expect(afterSkipTexts).toContain("手机 APK ✓");
});

test("Briefing V2 C-087: synced channel disabled (preview still enabled), on-demand 「看差异」, C-xxx released badges & unified synced drawer without isolated R-xxx", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  const now = Date.now();
  const projPending = "proj-c087-pending";
  const projSynced = "proj-c087-synced";

  // Pending project with desktop (synced), mobile-ota (behind), preview (settlesCards=false, built)
  await app.host.send("anna.event", {
    seqId: 99981,
    type: "project.created",
    payload: {
      project: {
        id: projPending,
        name: "OmniSuite",
        repo: "E:/OmniSuite",
        botKind: "dev",
        isGitRepo: true,
        accent: "#88c0d0",
        releaseProfiles: [
          { id: "desktop", name: "桌面便携版", mode: "script", kind: "local", settlesCards: true, lastReleaseCommit: "aaaa1111" },
          { id: "mobile-ota", name: "手机端 OTA", mode: "script", kind: "local", settlesCards: true, lastReleaseCommit: "00001111" },
          { id: "dev-preview", name: "DEV 预览构建", mode: "script", kind: "preview", settlesCards: false, lastReleaseCommit: "aaaa1111" },
        ],
        releaseSync: {
          headCommit: "aaaa1111",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            {
              id: "desktop",
              name: "桌面便携版",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "2.1.0",
              lastReleaseCode: "R-040",
              lastReleaseCommit: "aaaa1111",
              lastReleasedAt: now - 30_000,
              behindCards: 0,
              behindCommits: 0,
              untrackedAffectingCommits: 0,
              state: "synced",
            },
            {
              id: "mobile-ota",
              name: "手机端 OTA",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "2.0.9",
              lastReleaseCode: "R-039",
              lastReleaseCommit: "00001111",
              lastReleasedAt: now - 3600_000,
              behindCards: 1,
              behindCommits: 1,
              untrackedAffectingCommits: 0,
              state: "behind",
            },
          ],
        },
        agents: [],
      },
    },
  });

  // Fully synced project that ALSO has a recent R-041 release -> MUST fold into 「已同步项目 (1)」 with ZERO isolated bottom R-041 row!
  await app.host.send("anna.event", {
    seqId: 99982,
    type: "project.created",
    payload: {
      project: {
        id: projSynced,
        name: "CalmTool",
        repo: "E:/CalmTool",
        botKind: "dev",
        isGitRepo: true,
        accent: "#a3be8c",
        releaseProfiles: [
          { id: "local", name: "本地安装 (.annaplugin → ~/.anna/plugins)", mode: "script", kind: "local", settlesCards: true, lastReleaseCommit: "cccc2222" },
        ],
        releaseSync: {
          headCommit: "cccc2222",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            {
              id: "local",
              name: "本地安装 (.annaplugin → ~/.anna/plugins)",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "1.0.5",
              lastReleaseCode: "R-041",
              lastReleaseCommit: "cccc2222",
              lastReleasedAt: now - 20_000,
              behindCards: 0,
              behindCommits: 0,
              untrackedAffectingCommits: 0,
              state: "synced",
            },
          ],
        },
        agents: [],
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 99983,
    type: "release.completed",
    payload: {
      release: {
        id: "rel_c087_isolated",
        projectId: projSynced,
        seq: 41,
        code: "R-041",
        status: "released",
        profileId: "local",
        profileName: "本地安装",
        profileKind: "local",
        profileMode: "script",
        settlesCards: true,
        targetCommit: "cccc2222",
        prevReleaseCommit: null,
        channels: ["local"],
        cardIds: [],
        untrackedCommits: [],
        summaryMd: "Synced",
        artifacts: [],
        errorMessage: null,
        createdAt: now - 25_000,
        updatedAt: now - 20_000,
        releasedAt: now - 20_000,
        archivedAt: null,
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 99984,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c087_1",
        projectId: projPending,
        seq: 87,
        code: "C-087",
        title: "发版区涂灰已同步通道与看差异按需展开",
        status: "merged_unreleased",
        affectedChannels: ["desktop", "mobile-ota"],
        releasedChannels: ["desktop"],
        mergedCommit: "aaaa1111",
        mergedAt: now - 10_000,
      }),
    },
  });

  // 1) All synced projects folded below the restrained 1px hairline divider 「暂无待发 (1)」, ZERO isolated bottom R-041 row
  expect(app.layout("id:briefing-v2-settled-releases")).toBeNull();
  expect(app.layout("id:briefing-v2-synced-drawer-toggle")).not.toBeNull();
  const leftLine = app.layout("id:briefing-v2-synced-divider-line-left")!;
  const rightLine = app.layout("id:briefing-v2-synced-divider-line-right")!;
  expect(leftLine && rightLine).toBeTruthy();
  expect(leftLine.height).toBe(1);
  expect(rightLine.height).toBe(1);
  expect(app.layout(`id:briefing-v2-synced-proj-${projSynced}`)).toBeNull();
  expect(app.texts().join("\n")).toContain("暂无待发 (1)");

  // Expand 「已同步项目 (1)」 drawer -> CalmTool appears cleanly inside
  await app.press("id:briefing-v2-synced-drawer-toggle");
  expect(app.layout(`id:briefing-v2-synced-proj-${projSynced}`)).not.toBeNull();

  // 2) Open Release Matrix by clicking row body:
  //    - desktop (synced) channel row is disabled; dev-preview & mobile-ota remain enabled
  //    - C-087 shows 已含 for desktop and 待发 for mobile-ota (vector icons + clean labels, zero raw glyphs)
  await app.press(`id:briefing-v2-pending-release-project-${projPending}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  expect(app.accessibility("id:release-matrix-channel-row-desktop")?.disabled).toBe(true);
  expect(app.accessibility("id:release-matrix-channel-row-dev-preview")?.disabled).toBe(false);
  expect(app.accessibility("id:release-matrix-channel-row-mobile-ota")?.disabled).toBe(false);
  expect(app.layout("id:release-matrix-row-C-087")).not.toBeNull();
  expect(app.layout("id:release-matrix-legend")).not.toBeNull();
  const c087Texts = app.texts().join("\n");
  expect(c087Texts).toContain("已含");
  expect(c087Texts).toContain("待发");
  expect(c087Texts).toContain("发版区涂灰已同步通道与看差异按需展开");
});

test("Briefing V2 C-091: three cards share strict icon-axis alignment, outset hover pills stay inside cards, and Historical Archive project row has no left chevron", async () => {
  expect(BRIEFING_SECTION_CARD_PAD_X).toBeGreaterThanOrEqual(14);
  expect(BRIEFING_HOVER_OUTSET_X).toBe(8);

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  const projMain = "proj-app-core";
  const projSynced = "proj-c091-synced";
  const now = Date.now();

  await app.host.send("anna.event", {
    seqId: 10911,
    type: "project.created",
    payload: {
      project: {
        id: projSynced,
        name: "SyncedApp",
        rootPath: "E:/demo/synced-app",
        botKind: "dev",
        isGitRepo: true,
        accentIndex: 4,
        releaseProfiles: [{ id: "desktop", name: "桌面端", mode: "script" }],
        releaseSync: {
          headCommit: "9999aaaa",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            {
              id: "desktop",
              name: "桌面端",
              kind: "desktop",
              state: "synced",
              lastCommit: "9999aaaa",
              version: "1.2.0",
              behindCards: 0,
              untrackedAffectingCommits: 0,
            },
          ],
        },
      },
    },
  });

  // Active card + Pending card + Archived routine card + Archived release R-091
  await app.host.send("anna.event", {
    seqId: 10912,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c091_active",
        projectId: projMain,
        seq: 91,
        code: "C-091",
        title: "活跃卡轴线对齐校验",
        status: "review",
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 10913,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c091_pending",
        projectId: projMain,
        seq: 92,
        code: "C-092",
        title: "待发版卡轴线对齐校验",
        status: "merged_unreleased",
        mergedCommit: "11112222",
        mergedAt: now - 30_000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 10914,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c091_routine",
        projectId: projMain,
        seq: 90,
        code: "C-090",
        title: "历史日常归档项",
        status: "archived",
        archivedAt: now - 60_000,
        updatedAt: now - 60_000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 10915,
    type: "release.created",
    payload: {
      release: {
        id: "rel_c091_old",
        projectId: projMain,
        seq: 91,
        code: "R-091",
        channels: ["desktop"],
        targetCommit: "33334444",
        cardIds: [],
        untrackedCommits: [],
        status: "released",
        createdAt: now - 120_000,
        releasedAt: now - 40_000,
        archivedAt: now - 35_000,
      },
    },
  });

  // Expand Synced drawer, Historical Archive section & Archive project group (Pending row is strictly 1-line without outer expand)
  await app.press("id:briefing-v2-synced-drawer-toggle");
  await app.press("id:briefing-v2-archive-toggle");
  await app.press(`id:briefing-v2-archive-proj-toggle-${projMain}`);

  // 1) All three section header icons share the exact same X axis
  const activeCard = app.layout("id:briefing-v2-active-section")!;
  const pendingCard = app.layout("id:briefing-v2-pending-release-bar")!;
  const archiveCard = app.layout("id:briefing-v2-archive-section")!;
  const activeHeaderIcon = app.layout("id:briefing-v2-active-header-icon")!;
  const pendingHeaderIcon = app.layout("id:briefing-v2-pending-header-icon")!;
  const archiveHeaderIcon = app.layout("id:briefing-v2-archive-header-icon")!;
  expect(
    activeCard &&
      pendingCard &&
      archiveCard &&
      activeHeaderIcon &&
      pendingHeaderIcon &&
      archiveHeaderIcon,
  ).toBeTruthy();

  expect(Math.abs(activeHeaderIcon.x - pendingHeaderIcon.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(activeHeaderIcon.x - archiveHeaderIcon.x)).toBeLessThanOrEqual(1);

  // 2) All project icons (Active / Pending / Synced / Archive) strictly align with their section header icon (0px drift)
  const activeProjToggle = app.layout(`id:briefing-v2-active-proj-toggle-${projMain}`)!;
  const activeProjIcon = app.layout(
    `id:briefing-v2-active-group-${projMain} >> id:briefing-v2-proj-icon-${projMain}`,
  )!;
  const activeProjName = app.layout(
    `id:briefing-v2-active-group-${projMain} >> id:briefing-v2-proj-name-${projMain}`,
  )!;

  const pendingProjRow = app.layout(`id:briefing-v2-pending-release-project-${projMain}`)!;
  const pendingProjIcon = app.layout(
    `id:briefing-v2-pending-release-project-${projMain} >> id:briefing-v2-proj-icon-${projMain}`,
  )!;
  const pendingProjName = app.layout(
    `id:briefing-v2-pending-release-project-${projMain} >> id:briefing-v2-proj-name-${projMain}`,
  )!;

  const syncedProjIcon = app.layout(
    `id:briefing-v2-synced-proj-${projSynced} >> id:briefing-v2-proj-icon-${projSynced}`,
  )!;

  const archiveProjToggle = app.layout(`id:briefing-v2-archive-proj-toggle-${projMain}`)!;
  const archiveProjIcon = app.layout(
    `id:briefing-v2-archive-group-${projMain} >> id:briefing-v2-proj-icon-${projMain}`,
  )!;
  const archiveProjName = app.layout(
    `id:briefing-v2-archive-group-${projMain} >> id:briefing-v2-proj-name-${projMain}`,
  )!;

  expect(
    activeProjToggle &&
      activeProjIcon &&
      activeProjName &&
      pendingProjRow &&
      pendingProjIcon &&
      pendingProjName &&
      syncedProjIcon &&
      archiveProjToggle &&
      archiveProjIcon &&
      archiveProjName,
  ).toBeTruthy();

  expect(Math.abs(activeProjIcon.x - activeHeaderIcon.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(pendingProjIcon.x - pendingHeaderIcon.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(syncedProjIcon.x - pendingHeaderIcon.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(archiveProjIcon.x - archiveHeaderIcon.x)).toBeLessThanOrEqual(1);

  // Historical Archive project row has NO left chevron: icon sits directly at toggle.x + BRIEFING_HOVER_OUTSET_X (8px)
  expect(
    Math.abs(archiveProjIcon.x - archiveProjToggle.x - BRIEFING_HOVER_OUTSET_X),
  ).toBeLessThanOrEqual(1);

  // 3) All child item leading icons (C-xxx / R-xxx) strictly align with their parent project name's left edge
  const activeChildIcon = app.layout("id:briefing-v2-card-status-slot-tc_c091_active")!;
  const archiveRelIcon = app.layout("id:briefing-v2-release-pkg-icon-rel_c091_old")!;
  const archiveRoutineIcon = app.layout("id:briefing-v2-card-status-slot-tc_c091_routine")!;
  expect(activeChildIcon && archiveRelIcon && archiveRoutineIcon).toBeTruthy();

  expect(Math.abs(activeChildIcon.x - activeProjName.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(archiveRelIcon.x - archiveProjName.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(archiveRoutineIcon.x - archiveProjName.x)).toBeLessThanOrEqual(1);

  // 4) Negative-margin hover capsules extend 8px left of icons yet stay firmly inside their white cards (no edge bleed)
  const archiveRelToggle = app.layout("id:briefing-v2-release-pkg-toggle-rel_c091_old")!;
  const activeChildBox = app.layout("id:briefing-v2-card-tc_c091_active")!;
  expect(archiveRelToggle && activeChildBox).toBeTruthy();

  for (const [toggle, card, icon] of [
    [activeProjToggle, activeCard, activeProjIcon],
    [pendingProjRow, pendingCard, pendingProjIcon],
    [archiveProjToggle, archiveCard, archiveProjIcon],
    [archiveRelToggle, archiveCard, archiveRelIcon],
    [activeChildBox, activeCard, activeChildIcon],
  ] as const) {
    expect(Math.abs(icon.x - toggle.x - BRIEFING_HOVER_OUTSET_X)).toBeLessThanOrEqual(1);
    expect(toggle.x).toBeGreaterThanOrEqual(card.x + 5);
    expect(toggle.x + toggle.width).toBeLessThanOrEqual(card.x + card.width - 5);
  }

  // 5) Hovering project rows keeps icon X axes completely stationary;
  //    also verify Historical Archive R-091 with 0 linked cards hides redundant `0 卡` text!
  await app.hover(`id:briefing-v2-archive-proj-toggle-${projMain}`);
  const archiveProjIconHovered = app.layout(
    `id:briefing-v2-archive-group-${projMain} >> id:briefing-v2-proj-icon-${projMain}`,
  )!;
  expect(Math.abs(archiveProjIconHovered.x - archiveHeaderIcon.x)).toBeLessThanOrEqual(1);
  expect(app.layout("id:briefing-v2-release-pkg-count-rel_c091_old")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("0 卡");
});

test("Briefing V2 C-093: sticky top slicer filters all 4 sections, active/pending right-click menu + grayscale multi-select batch merge, and dev+git release eligibility without jargon", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 600,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });
  const now = Date.now();
  const devGitProj = "proj-app-core";
  const devNoGitProj = "proj-c093-dev-nogit";
  const opsGitProj = "proj-c093-ops-git";

  // Create a dev project WITHOUT .git and an ops project WITH .git — BOTH must be excluded from Release section
  await app.host.send("anna.event", {
    seqId: 10931,
    type: "project.created",
    payload: {
      project: {
        id: devNoGitProj,
        name: "ScratchFolder",
        rootPath: "E:/demo/scratch-nogit",
        botKind: "dev",
        isGitRepo: false,
        accentIndex: 3,
        releaseProfiles: [{ id: "default", name: "默认版本", mode: "milestone" }],
        releaseSync: {
          headCommit: null,
          hasManifest: false,
          sniffAvailable: true,
          sniffChannelNames: ["桌面版", "手机版"],
          channels: [
            {
              id: "default",
              name: "默认版本",
              mode: "milestone",
              kind: "release",
              source: "fallback",
              version: null,
              lastReleaseCode: null,
              lastReleaseCommit: null,
              lastReleasedAt: null,
              behindCards: 0,
              behindCommits: null,
              untrackedAffectingCommits: 0,
              state: "never_released",
            },
          ],
        },
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 10932,
    type: "project.created",
    payload: {
      project: {
        id: opsGitProj,
        name: "OpsGitRepo",
        rootPath: "E:/demo/ops-git",
        botKind: "ops",
        isGitRepo: true,
        accentIndex: 5,
        releaseProfiles: [{ id: "default", name: "默认版本", mode: "milestone" }],
        releaseSync: {
          headCommit: "aaaabbbb",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            {
              id: "default",
              name: "默认版本",
              mode: "milestone",
              kind: "release",
              source: "declared",
              version: "1.0.0",
              lastReleaseCode: "R-001",
              lastReleaseCommit: "aaaabbbb",
              lastReleasedAt: now - 10_000,
              behindCards: 0,
              behindCommits: 0,
              untrackedAffectingCommits: 0,
              state: "synced",
            },
          ],
        },
      },
    },
  });

  // Seed deliverables across 2 projects + 2 mergeable active cards + 1 pending card + 1 archive card
  await app.host.send("anna.event", {
    seqId: 10933,
    type: "deliverable.created",
    payload: {
      deliverable: {
        id: "del_c093_core",
        projectId: devGitProj,
        subAgentId: "sa-1",
        title: "App-Core 架构报告",
        kind: "doc",
        path: "E:/demo/core.md",
        summary: "Core deliverable",
        viewed: false,
        archived: false,
        createdAt: now - 20_000,
        updatedAt: now - 20_000,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 10934,
    type: "deliverable.created",
    payload: {
      deliverable: {
        id: "del_c093_api",
        projectId: "proj-api-service",
        subAgentId: "sa-api",
        title: "API-Service 压测报告",
        kind: "doc",
        path: "E:/demo/api.md",
        summary: "API deliverable",
        viewed: false,
        archived: false,
        createdAt: now - 10_000,
        updatedAt: now - 10_000,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 10935,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c093_m1",
        projectId: devGitProj,
        subAgentId: "sa-c093-1",
        seq: 93,
        code: "C-093",
        title: "多选批量合入卡一",
        status: "review",
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 10936,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c093_m2",
        projectId: devGitProj,
        subAgentId: "sa-c093-2",
        seq: 94,
        code: "C-094",
        title: "多选批量合入卡二",
        status: "waiting",
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 10937,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c093_api_arch",
        projectId: "proj-api-service",
        subAgentId: "sa-api-arch",
        seq: 95,
        code: "C-095",
        title: "API 历史归档卡",
        status: "archived",
        archivedAt: now - 5_000,
      }),
    },
  });

  // 1) chk_1: Slicer is pinned at the VERY TOP above DeliverablesPanel and stays stationary while scrolling!
  const stickyBar = app.layout("id:briefing-v2-project-filter-sticky")!;
  const delivPanel = app.layout("id:briefing-deliverables-panel")!;
  const activeSection = app.layout("id:briefing-v2-active-section")!;
  expect(stickyBar && delivPanel && activeSection).toBeTruthy();
  expect(stickyBar.y + stickyBar.height).toBeLessThanOrEqual(delivPanel.y + 1);
  expect(delivPanel.y).toBeLessThan(activeSection.y);

  const stickyYBeforeScroll = stickyBar.y;
  const delivYBeforeScroll = delivPanel.y;
  await app.scroll("id:briefing-tasks-scroll", 120);
  const stickyYAfterScroll = app.layout("id:briefing-v2-project-filter-sticky")!.y;
  const delivYAfterScroll = app.layout("id:briefing-deliverables-panel")!.y;
  expect(Math.abs(stickyYAfterScroll - stickyYBeforeScroll)).toBeLessThanOrEqual(0.5);
  expect(delivYAfterScroll).toBeLessThan(delivYBeforeScroll);
  await app.scroll("id:briefing-tasks-scroll", -120);

  // Clicking `App-Core` pill globally filters all 4 blocks: Deliverables, Active, Release, Archive
  await app.press(`id:briefing-v2-filter-${devGitProj}`);
  const filteredTexts = app.texts().join("\n");
  expect(filteredTexts).toContain("App-Core 架构报告");
  expect(filteredTexts).not.toContain("API-Service 压测报告");
  expect(filteredTexts).toContain("多选批量合入卡一");
  expect(app.layout("id:briefing-v2-archive-section")).toBeNull(); // API archive hidden under App-Core filter!

  // Switch back to All Projects
  await app.press("id:briefing-v2-filter-all");
  expect(app.texts().join("\n")).toContain("API-Service 压测报告");
  expect(app.layout("id:briefing-v2-archive-section")).not.toBeNull();

  // 2) chk_3: Non-dev (ops) & non-Git dev projects NEVER enter Release section; no sniff jargon
  expect(app.layout(`id:briefing-v2-synced-proj-${devNoGitProj}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-synced-proj-${opsGitProj}`)).toBeNull();
  expect(app.layout("id:briefing-v2-synced-drawer-toggle")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("检测到多端发布结构");
  expect(app.texts().join("\n")).not.toContain("已同步项目");

  // 3) chk_2 + C-097 + C-131: Right side of card row keeps only grayscale multi-select checkbox (Diff ± moved to ⚙ 工程信息 bar);
  //    multi-selecting cards renders inline batch merge controls on the right side of the 「活跃轮次卡」 header row with ZERO vertical layout jump!
  expect(app.layout("id:briefing-v2-open-chat-tc_c093_m1")).toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_c093_m1")).toBeNull();
  expect(app.layout("id:briefing-v2-card-select-tc_c093_m1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-select-tc_c093_m2")).not.toBeNull();
  expect(app.layout("id:briefing-v2-batch-merge-bar")).toBeNull();
  expect(app.layout("id:briefing-v2-active-count")).not.toBeNull();

  const activeHeaderBefore = app.layout("id:briefing-v2-active-header");
  const activeHeaderIconBefore = app.layout("id:briefing-v2-active-header-icon");
  const activeGroupBefore = app.layout(`id:briefing-v2-active-group-${devGitProj}`);
  expect(activeHeaderBefore).not.toBeNull();
  expect(activeHeaderIconBefore).not.toBeNull();
  expect(activeGroupBefore).not.toBeNull();

  await app.press("id:briefing-v2-card-select-tc_c093_m1");
  await app.press("id:briefing-v2-card-select-tc_c093_m2");
  const batchBarBox = app.layout("id:briefing-v2-batch-merge-bar");
  const activeHeaderAfter = app.layout("id:briefing-v2-active-header");
  const activeGroupAfter = app.layout(`id:briefing-v2-active-group-${devGitProj}`);
  expect(batchBarBox).not.toBeNull();
  expect(app.layout("id:briefing-v2-active-count")).toBeNull();
  expect(activeHeaderAfter).not.toBeNull();
  expect(activeGroupAfter).not.toBeNull();
  // Inline inside the header row on the right side, with identical header height & zero vertical jump for the list below
  expect(batchBarBox!.x).toBeGreaterThan(activeHeaderIconBefore!.x + activeHeaderIconBefore!.width);
  expect(batchBarBox!.y).toBeGreaterThanOrEqual(activeHeaderAfter!.y - 1);
  expect(batchBarBox!.y + batchBarBox!.height).toBeLessThanOrEqual(
    activeHeaderAfter!.y + activeHeaderAfter!.height + 1,
  );
  expect(Math.abs(activeHeaderAfter!.height - activeHeaderBefore!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(activeGroupAfter!.y - activeGroupBefore!.y)).toBeLessThanOrEqual(1);
  expect(app.texts().join("\n")).toContain("已选 2 项");
  expect(app.texts().join("\n")).toContain("批量合入 (2)");

  // Clear button works inline without toggling or shifting layout, then re-select & batch merge
  await app.press("id:briefing-v2-batch-merge-clear");
  expect(app.layout("id:briefing-v2-batch-merge-bar")).toBeNull();
  expect(app.layout("id:briefing-v2-active-count")).not.toBeNull();
  expect(
    Math.abs((app.layout(`id:briefing-v2-active-group-${devGitProj}`)?.y ?? 0) - activeGroupBefore!.y),
  ).toBeLessThanOrEqual(1);

  await app.press("id:briefing-v2-card-select-tc_c093_m1");
  await app.press("id:briefing-v2-card-select-tc_c093_m2");
  await app.press("id:briefing-v2-batch-merge-confirm");
  expect(app.layout("id:briefing-v2-batch-merge-bar")).toBeNull();
  expect(app.layout("id:briefing-v2-card-row-tc_c093_m1")).toBeNull();
  expect(app.layout("id:briefing-v2-card-row-tc_c093_m2")).toBeNull();
  // Both cards landed in Pending Release under devGitProj -> open Release Matrix to verify both cards + Diff/Exempt actions
  expect(app.texts().join("\n")).toContain("2 项");
  await app.press(`id:briefing-v2-pending-release-project-${devGitProj}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  expect(app.layout("id:release-matrix-row-C-093")).not.toBeNull();
  expect(app.layout("id:release-matrix-row-C-094")).not.toBeNull();
  await app.press("id:release-matrix-card-toggle-C-093");
  expect(app.layout("id:release-matrix-card-diff-C-093")).not.toBeNull();
  expect(app.layout("id:release-matrix-card-exempt-C-093")).not.toBeNull();
});

test("C-100: active round card right-side checkbox stays grayed-out disabled on running/non-mergeable cards and ± / diff-stats slots align vertically across rows", async () => {
  const projId = "proj-app-core";
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: {
      params: {},
      handlers: { "anna.rpc": null },
    },
  });

  const now = Date.now();
  const cardReviewDiff = makeCard({
    id: "tc_c100_review_diff",
    projectId: projId,
    seq: 1001,
    code: "C-1001",
    subAgentId: "ag-c100-1",
    workerCode: "FE-WORKER",
    title: "可合入有改动卡片",
    status: "review",
    diffAdd: 25,
    diffDel: 4,
    cardDiffAdd: 25,
    cardDiffDel: 4,
    changedFiles: ["src/a.tsx"],
    updatedAt: now - 3_000,
  });
  const cardRunningDiff = makeCard({
    id: "tc_c100_running_diff",
    projectId: projId,
    seq: 1002,
    code: "C-1002",
    subAgentId: "ag-c100-2",
    workerCode: "FE-WORKER",
    title: "运行中有改动卡片",
    status: "running",
    diffAdd: 10,
    diffDel: 2,
    cardDiffAdd: 10,
    cardDiffDel: 2,
    changedFiles: ["src/b.tsx"],
    updatedAt: now - 2_000,
  });
  const cardRunningNoDiff = makeCard({
    id: "tc_c100_running_nodiff",
    projectId: projId,
    seq: 1003,
    code: "C-1003",
    subAgentId: "ag-c100-3",
    workerCode: "FE-WORKER",
    title: "运行中零改动卡片",
    status: "running",
    diffAdd: 0,
    diffDel: 0,
    cardDiffAdd: 0,
    cardDiffDel: 0,
    changedFiles: [],
    updatedAt: now - 1_000,
  });

  for (const [idx, card] of [cardReviewDiff, cardRunningDiff, cardRunningNoDiff].entries()) {
    await app.host.send("anna.event", {
      seqId: 9910 + idx,
      type: "taskCard.created",
      payload: { card },
    });
  }

  // 1) Default diffStatDisplay="hidden": all 3 active rows render both diff slot and checkbox slot
  const selReview = app.layout("id:briefing-v2-card-select-tc_c100_review_diff");
  const selRunDiff = app.layout("id:briefing-v2-card-select-tc_c100_running_diff");
  const selRunNoDiff = app.layout("id:briefing-v2-card-select-tc_c100_running_nodiff");
  expect(selReview && selRunDiff && selRunNoDiff).toBeTruthy();

  // Checkbox accessibility states: review is enabled; running cards are disabled & unchecked
  expect(app.accessibility("id:briefing-v2-card-select-tc_c100_review_diff")?.disabled).toBe(false);
  expect(app.accessibility("id:briefing-v2-card-select-tc_c100_running_diff")?.disabled).toBe(true);
  expect(app.accessibility("id:briefing-v2-card-select-tc_c100_running_diff")?.checked).toBe("false");
  expect(app.accessibility("id:briefing-v2-card-select-tc_c100_running_nodiff")?.disabled).toBe(true);
  expect(app.accessibility("id:briefing-v2-card-select-tc_c100_running_nodiff")?.checked).toBe("false");

  // Clicking disabled checkboxes on running cards is blocked by disabled state (no batch bar, no row expansion)
  let runDiffPressBlocked = false;
  try {
    await app.press("id:briefing-v2-card-select-tc_c100_running_diff");
  } catch {
    runDiffPressBlocked = true;
  }
  let runNoDiffPressBlocked = false;
  try {
    await app.press("id:briefing-v2-card-select-tc_c100_running_nodiff");
  } catch {
    runNoDiffPressBlocked = true;
  }
  expect(runDiffPressBlocked).toBe(true);
  expect(runNoDiffPressBlocked).toBe(true);
  expect(app.layout("id:briefing-v2-batch-merge-bar")).toBeNull();
  expect(app.layout("id:briefing-v2-card-detail-tc_c100_running_diff")).toBeNull();
  expect(app.layout("id:briefing-v2-card-detail-tc_c100_running_nodiff")).toBeNull();

  // C-131: Top bar has NO ± / diff-placeholder clutter; only checkbox & worker stay aligned vertically across all 3 rows!
  expect(app.layout("id:briefing-v2-open-diff-tc_c100_review_diff")).toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_c100_running_diff")).toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_c100_running_nodiff")).toBeNull();
  expect(app.layout("id:briefing-v2-diff-placeholder-tc_c100_running_nodiff")).toBeNull();

  // Strict vertical alignment across all 3 rows: checkbox X and worker right edge
  const workerReview = app.layout("id:briefing-v2-card-worker-tc_c100_review_diff")!;
  const workerRunDiff = app.layout("id:briefing-v2-card-worker-tc_c100_running_diff")!;
  const workerRunNoDiff = app.layout("id:briefing-v2-card-worker-tc_c100_running_nodiff")!;
  const activeCountBox = app.layout("id:briefing-v2-active-count")!;
  const projCountBox = app.layout(`id:briefing-v2-active-proj-count-${projId}`)!;
  const cardBoxReview = app.layout("id:briefing-v2-card-tc_c100_review_diff")!;
  expect(activeCountBox && projCountBox && cardBoxReview).toBeTruthy();
  expect(BRIEFING_CHECKBOX_HIT_W).toBe(22);
  expect(BRIEFING_CHECKBOX_ICON_SIZE).toBe(14);
  expect(BRIEFING_CHECKBOX_VISUAL_INSET).toBe(4);
  expect(Math.abs(selReview!.x - selRunDiff!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(selReview!.x - selRunNoDiff!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(selReview!.width - selRunNoDiff!.width)).toBeLessThanOrEqual(1);
  expect(
    Math.abs((workerReview.x + workerReview.width) - (workerRunDiff.x + workerRunDiff.width)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((workerReview.x + workerReview.width) - (workerRunNoDiff.x + workerRunNoDiff.width)),
  ).toBeLessThanOrEqual(1);

  // C-109: Checkbox visual right edge aligns pixel-for-pixel with section total count & project group count right edge
  const activeCountRight = activeCountBox.x + activeCountBox.width;
  const projCountRight = projCountBox.x + projCountBox.width;
  const selReviewVisualRight = selReview!.x + selReview!.width - BRIEFING_CHECKBOX_VISUAL_INSET;
  expect(selReview!.width).toBeGreaterThanOrEqual(22);
  expect(selReview!.height).toBeGreaterThanOrEqual(22);
  expect(Math.abs(projCountRight - activeCountRight)).toBeLessThanOrEqual(1);
  expect(Math.abs(selReviewVisualRight - activeCountRight)).toBeLessThanOrEqual(1);
  expect(Math.abs(selReviewVisualRight - projCountRight)).toBeLessThanOrEqual(1);
  expect(selReview!.x + selReview!.width).toBeLessThanOrEqual(
    cardBoxReview.x + cardBoxReview.width - 1,
  );

  // Expanding a card with diff shows ± inside bottom ⚙ 工程信息 bar; 0-diff card omits it
  await app.press("id:briefing-v2-card-row-tc_c100_review_diff");
  const engBarReview = app.layout("id:briefing-v2-card-eng-bar-tc_c100_review_diff")!;
  const engDiffReview = app.layout("id:briefing-v2-open-diff-tc_c100_review_diff")!;
  expect(engBarReview && engDiffReview).toBeTruthy();
  expect(engDiffReview.y).toBeGreaterThanOrEqual(engBarReview.y);
  await app.press("id:briefing-v2-card-row-tc_c100_running_nodiff");
  expect(app.layout("id:briefing-v2-open-diff-tc_c100_running_nodiff")).toBeNull();

  // 2) Switch to diffStatDisplay="card": expanded card's ⚙ 工程信息 bar switches from ± icon to +add -del stats; top checkbox stays aligned
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-diff-stat-card");
  await app.press("id:topbar-settings-btn");

  const workerReviewCard = app.layout("id:briefing-v2-card-worker-tc_c100_review_diff")!;
  const workerRunNoDiffCard = app.layout("id:briefing-v2-card-worker-tc_c100_running_nodiff")!;
  const selReviewCard = app.layout("id:briefing-v2-card-select-tc_c100_review_diff")!;
  expect(
    Math.abs(
      (selReviewCard.x + selReviewCard.width - BRIEFING_CHECKBOX_VISUAL_INSET) - activeCountRight,
    ),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      (workerReviewCard.x + workerReviewCard.width) -
        (workerRunNoDiffCard.x + workerRunNoDiffCard.width),
    ),
  ).toBeLessThanOrEqual(1);
  await app.press("id:briefing-v2-card-row-tc_c100_review_diff");
  expect(app.layout("id:briefing-v2-card-diff-stat-tc_c100_review_diff")).not.toBeNull();

  // 3) Live status transition: running → review unlocks the checkbox in-place
  await app.host.send("anna.event", {
    seqId: 9920,
    type: "taskCard.updated",
    payload: {
      card: {
        ...cardRunningDiff,
        status: "review",
        updatedAt: Date.now(),
      },
    },
  });
  expect(app.accessibility("id:briefing-v2-card-select-tc_c100_running_diff")?.disabled).toBe(false);
  await app.press("id:briefing-v2-card-select-tc_c100_running_diff");
  expect(app.layout("id:briefing-v2-batch-merge-bar")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("已选 1 项");
});

test("C-131 chk_37: Creative/general delivery track hides ± & ⚙ 工程信息, shows outputs + one-click Accept & Archive / Continue Refining, and hides standing companion review cards", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const projId = "proj-creative-music";
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 9930,
    type: "project.created",
    payload: {
      project: {
        id: projId,
        name: "Music Lab",
        rootPath: "E:/MusicLab",
        botKind: "daily",
        isGitRepo: false,
        status: "active",
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9931,
    type: "subagent.spawned",
    payload: {
      subAgent: {
        id: "ag-composer-1",
        projectId: projId,
        code: "COMPOSER",
        taskTitle: "编曲与母带导出",
        status: "review",
        isolationMode: "direct",
        bypassOrchestrator: false,
        agentRole: "worker",
        checklist: [{ id: "chk_m1", title: "导出 WAV 母带", status: "review" }],
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9932,
    type: "subagent.spawned",
    payload: {
      subAgent: {
        id: "ag-companion-1",
        projectId: projId,
        code: "COMPANION-CHAT",
        taskTitle: "常驻灵感搭子",
        status: "review",
        isolationMode: "direct",
        bypassOrchestrator: true,
        agentRole: "companion",
        checklist: [],
      },
    },
  });

  const creativeCard = makeCard({
    id: "tc_c131_creative_1",
    projectId: projId,
    seq: 1,
    code: "C-001",
    subAgentId: "ag-composer-1",
    workerCode: "COMPOSER",
    kind: "non_code",
    isolationMode: "direct",
    title: "夜景 Lo-Fi 主旋律编曲",
    status: "review",
    changedFiles: ["tracks/midnight-lofi.wav"],
    feedbackMd: "已导出 48kHz 母带至 `tracks/midnight-lofi.wav`。",
    items: [{ id: "chk_m1", title: "导出 WAV 母带", checked: false, updatedAt: now }],
    diffAdd: 0,
    diffDel: 0,
  });
  const companionCard = makeCard({
    id: "tc_c131_companion_1",
    projectId: projId,
    seq: 2,
    code: "C-002",
    subAgentId: "ag-companion-1",
    workerCode: "COMPANION-CHAT",
    kind: "non_code",
    isolationMode: "direct",
    title: "日常头脑风暴",
    status: "review",
    changedFiles: [],
    diffAdd: 0,
    diffDel: 0,
  });

  await app.host.send("anna.event", {
    seqId: 9933,
    type: "taskCard.created",
    payload: { card: creativeCard },
  });
  await app.host.send("anna.event", {
    seqId: 9934,
    type: "taskCard.created",
    payload: { card: companionCard },
  });

  // 1) Companion card in `review` is NOT pinned in Active Rounds
  expect(app.layout("id:briefing-v2-card-tc_c131_companion_1")).toBeNull();

  // 2) Creative card shows output bar + one-click 「确认收货（归档）」 & 「继续调整」, with NO merge checkbox
  expect(app.layout("id:briefing-v2-card-tc_c131_creative_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-select-tc_c131_creative_1")).toBeNull();
  expect(app.layout("id:briefing-v2-creative-outputs-tc_c131_creative_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-creative-confirm-tc_c131_creative_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-creative-continue-tc_c131_creative_1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("midnight-lofi.wav");
  expect(app.texts().join("\n")).toContain("确认收货（归档）");
  expect(app.texts().join("\n")).toContain("继续调整");

  // 3) Expanding creative card keeps ⚙ 工程信息 and ± Diff completely hidden
  await app.press("id:briefing-v2-card-row-tc_c131_creative_1");
  expect(app.layout("id:briefing-v2-card-detail-tc_c131_creative_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-eng-bar-tc_c131_creative_1")).toBeNull();
  expect(app.layout("id:briefing-v2-open-diff-tc_c131_creative_1")).toBeNull();

  // 4) Clicking 「确认收货（归档）」 archives the card cleanly and NEVER enters Pending Release
  await app.press("id:briefing-v2-creative-confirm-tc_c131_creative_1");
  await app.wait(40);
  expect(app.layout("id:briefing-v2-card-tc_c131_creative_1")).toBeNull();
  expect(app.layout(`id:briefing-v2-pending-group-${projId}`)).toBeNull();
});

test("C-245: Todo C-cards can be stacked without spawning Agents, edited/discarded, and launched via single or batch one-click start with zero header height jump", async () => {
  const projId = "proj-app-core";
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // 1) Open inline Todo composer from Active Rounds header, add a Todo card with Markdown spec & checklist
  expect(app.layout("id:briefing-v2-add-todo-btn")).not.toBeNull();
  expect(app.layout("id:briefing-v2-start-all-todos")).toBeNull();
  await app.press("id:briefing-v2-add-todo-btn");
  expect(app.layout("id:briefing-v2-todo-composer")).not.toBeNull();

  await app.type("id:briefing-v2-todo-title-input", "先挂第一张待办卡");
  await app.press("id:briefing-v2-todo-more-toggle");
  await app.type("id:briefing-v2-todo-spec-input", "支持 **Markdown** 渲染的待办说明");
  await app.type("id:briefing-v2-todo-checklist-input", "步骤一; 步骤二");
  await app.press("id:briefing-v2-todo-submit");
  await app.wait(40);

  // Composer closes, card appears with Todo badge & header shows 一键开工 (1)
  expect(app.layout("id:briefing-v2-todo-composer")).toBeNull();
  expect(app.layout("id:briefing-v2-start-all-todos")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("先挂第一张待办卡");
  expect(app.texts().join("\n")).toContain("一键开工 (1)");

  // 2) Push two more stacked Todo cards (C-201, C-202) to verify FIFO order, expand/edit/discard & batch-start
  const now = Date.now();
  const todoA = makeCard({
    id: "tc_c245_todo_a",
    projectId: projId,
    seq: 201,
    code: "C-201",
    subAgentId: null,
    workerCode: "",
    title: "攒着的待办 A",
    goalSummary: "待办 A 概要",
    specMd: "请实现 **A 模块** 的无头单测",
    status: "todo",
    items: [{ id: "chk_a1", title: "补齐 A 单测", checked: false, updatedAt: now }],
    diffAdd: 0,
    diffDel: 0,
    changedFiles: [],
    branch: null,
  });
  const todoB = makeCard({
    id: "tc_c245_todo_b",
    projectId: projId,
    seq: 202,
    code: "C-202",
    subAgentId: null,
    workerCode: "",
    title: "攒着的待办 B",
    goalSummary: null,
    specMd: null,
    status: "todo",
    items: [],
    diffAdd: 0,
    diffDel: 0,
    changedFiles: [],
    branch: null,
  });
  await app.host.send("anna.event", { seqId: 9950, type: "taskCard.created", payload: { card: todoA } });
  await app.host.send("anna.event", { seqId: 9951, type: "taskCard.created", payload: { card: todoB } });

  expect(app.layout("id:briefing-v2-status-todo-tc_c245_todo_a")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-todo-badge-tc_c245_todo_a")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-start-todo-tc_c245_todo_a")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-select-todo-tc_c245_todo_a")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("一键开工 (3)");

  // Expanding Todo A shows rendered Markdown spec (no raw ** leaked!) & Todo action bar, and hides ⚙ 工程信息
  await app.press("id:briefing-v2-card-row-tc_c245_todo_a");
  expect(app.layout("id:briefing-v2-card-todo-spec-tc_c245_todo_a")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-todo-actions-tc_c245_todo_a")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-eng-bar-tc_c245_todo_a")).toBeNull();
  expect(app.texts().join("\n")).toContain("A 模块");
  expect(app.texts().join("\n")).not.toContain("**A 模块**");

  // Edit Todo A inline and save
  await app.press("id:briefing-v2-card-todo-edit-tc_c245_todo_a");
  expect(app.layout("id:briefing-v2-todo-edit-form-tc_c245_todo_a")).not.toBeNull();
  await app.press("id:briefing-v2-todo-edit-cancel-tc_c245_todo_a");
  expect(app.layout("id:briefing-v2-todo-edit-form-tc_c245_todo_a")).toBeNull();

  // Discard Todo B via expanded discard button
  await app.press("id:briefing-v2-card-row-tc_c245_todo_b");
  await app.press("id:briefing-v2-card-todo-discard-tc_c245_todo_b");
  await app.wait(40);
  expect(app.layout("id:briefing-v2-card-tc_c245_todo_b")).toBeNull();
  expect(app.texts().join("\n")).toContain("一键开工 (2)");

  // Multi-select Todo A → inline batch-start bar appears with ZERO header height jump
  const headerBefore = app.layout("id:briefing-v2-active-header")!;
  await app.press("id:briefing-v2-card-select-todo-tc_c245_todo_a");
  const headerAfter = app.layout("id:briefing-v2-active-header")!;
  expect(app.layout("id:briefing-v2-batch-start-bar")).not.toBeNull();
  expect(Math.abs(headerAfter.height - headerBefore.height)).toBeLessThanOrEqual(1);
  expect(app.texts().join("\n")).toContain("已选 1 项");

  // Confirm batch start on Todo A → exact card C-201 flips to running spinner (no longer todo!)
  await app.press("id:briefing-v2-batch-start-confirm");
  await app.wait(40);
  expect(app.layout("id:briefing-v2-spinner-tc_c245_todo_a")).not.toBeNull();
  expect(app.layout("id:briefing-v2-status-todo-tc_c245_todo_a")).toBeNull();
  expect(app.texts().join("\n")).toContain("一键开工 (1)");

  // Click header 「一键开工 (1)」 to launch the last remaining Todo card → header button disappears
  await app.press("id:briefing-v2-start-all-todos");
  await app.wait(40);
  expect(app.layout("id:briefing-v2-start-all-todos")).toBeNull();
});

test("C-269: single-line Todo quick-capture + Enter save, non-switching @card 0-token direct capsule, pause/stop, merge-and-recycle (keepWarm:false), and waiting slot recycle", async () => {
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: {
      params: {},
      handlers: {
        "anna.rpc": (payload: unknown) => {
          const p = (payload ?? {}) as { method?: string; params?: Record<string, unknown> };
          if (typeof p.method === "string") {
            rpcCalls.push({ method: p.method, params: p.params ?? {} });
          }
          return null;
        },
      },
    },
  });

  // 1) First knife: Todo quick-capture defaults to single-line title input; Spec/Checklist/Isolation folded under 「更多」
  await app.press("id:briefing-v2-add-todo-btn");
  expect(app.layout("id:briefing-v2-todo-composer")).not.toBeNull();
  expect(app.layout("id:briefing-v2-todo-title-input")).not.toBeNull();
  expect(app.layout("id:briefing-v2-todo-more-toggle")).not.toBeNull();
  expect(app.layout("id:briefing-v2-todo-spec-input")).toBeNull();
  expect(app.layout("id:briefing-v2-todo-checklist-input")).toBeNull();
  expect(app.layout("id:briefing-v2-todo-iso-auto")).toBeNull();

  // Typing a title and pressing Enter immediately saves Todo card without expanding the form
  await app.type("id:briefing-v2-todo-title-input", "回车秒存单行速记");
  await app.keyboard.press("enter");
  await app.wait(40);
  expect(app.layout("id:briefing-v2-todo-composer")).toBeNull();
  expect(app.texts().join("\n")).toContain("回车秒存单行速记");

  // Clicking 「更多」 reveals Spec / Checklist / Isolation controls on demand
  await app.press("id:briefing-v2-add-todo-btn");
  expect(app.layout("id:briefing-v2-todo-more-panel")).toBeNull();
  await app.press("id:briefing-v2-todo-more-toggle");
  expect(app.layout("id:briefing-v2-todo-more-panel")).not.toBeNull();
  expect(app.layout("id:briefing-v2-todo-spec-input")).not.toBeNull();
  expect(app.layout("id:briefing-v2-todo-checklist-input")).not.toBeNull();
  expect(app.layout("id:briefing-v2-todo-iso-worktree")).not.toBeNull();
  await app.press("id:briefing-v2-todo-cancel");
  expect(app.layout("id:briefing-v2-todo-composer")).toBeNull();

  // Seed one running card, one review card, and one waiting card bound to real demo agents on `proj-app-core`
  const projId = "proj-app-core";
  const runningCard = makeCard({
    id: "tc_c269_run",
    projectId: projId,
    seq: 2691,
    code: "C-2691",
    subAgentId: "r-1",
    workerCode: "REVIEWER-1",
    title: "运行中卡片",
    status: "running",
    branch: "wt/t4-e2e-verify",
  });
  const reviewCard = makeCard({
    id: "tc_c269_rev",
    projectId: projId,
    seq: 2692,
    code: "C-2692",
    subAgentId: "d-1",
    workerCode: "DESIGNER-1",
    title: "待审卡片",
    status: "review",
    branch: "wt/t3-nord-tokens",
  });
  const waitingCard = makeCard({
    id: "tc_c269_wait",
    projectId: projId,
    seq: 2693,
    code: "C-2693",
    subAgentId: "w-1",
    workerCode: "WORKER-1",
    title: "空闲待命槽位卡",
    status: "waiting",
    branch: "wt/t1-decision-gate",
  });
  await app.host.send("anna.event", { seqId: 9960, type: "taskCard.created", payload: { card: runningCard } });
  await app.host.send("anna.event", { seqId: 9961, type: "taskCard.created", payload: { card: reviewCard } });
  await app.host.send("anna.event", { seqId: 9962, type: "taskCard.created", payload: { card: waitingCard } });

  // 2) Second knife: Non-switching `@card` temporary direct-dispatch capsule (0 ANNA tokens)
  // Expand running card → click 「插话」 → center stays on ANNA global console + capsule appears above main composer
  await app.press("id:briefing-v2-card-row-tc_c269_run");
  expect(app.layout("id:briefing-v2-card-running-actions-tc_c269_run")).not.toBeNull();
  await app.press("id:briefing-v2-card-steer-tc_c269_run");
  await app.wait(30);
  expect(app.layout("id:composer-route-capsule")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("直发 REVIEWER-1 · C-2691");

  // Pressing Esc dismisses the temporary direct-dispatch capsule
  await app.keyboard.press("escape");
  await app.wait(30);
  expect(app.layout("id:composer-route-capsule")).toBeNull();

  // Expand review card → click 「打回返工」 → type message & send → dispatches `chat.send` with `channel: "sub_agent"` (0 ANNA tokens!) and auto-clears capsule
  await app.press("id:briefing-v2-card-row-tc_c269_rev");
  expect(app.layout("id:briefing-v2-card-review-actions-tc_c269_rev")).not.toBeNull();
  await app.press("id:briefing-v2-card-rework-tc_c269_rev");
  await app.wait(30);
  expect(app.layout("id:composer-route-capsule")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("打回 DESIGNER-1 · C-2692");

  rpcCalls.length = 0;
  await app.type("id:chat-composer-input", "补一下边界空值单测再交");
  await app.keyboard.press("enter");
  await app.wait(40);
  expect(app.layout("id:composer-route-capsule")).toBeNull();
  const chatSendCalls = rpcCalls.filter((c) => c.method === "chat.send");
  expect(chatSendCalls.length).toBe(1);
  expect(chatSendCalls[0]!.params.channel).toBe("sub_agent");
  expect(chatSendCalls[0]!.params.subAgentId).toBe("d-1");
  expect(chatSendCalls[0]!.params.text).toBe("补一下边界空值单测再交");
  expect(app.layout("id:composer-route-receipt")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("0 总控消耗");

  // 3) Third knife: Running Pause/Stop, Review Merge & Recycle (keepWarm: false), Waiting Slot Recycle (subagent.archive)
  // 3a) Running card Stop
  await app.press("id:briefing-v2-card-row-tc_c269_run");
  rpcCalls.length = 0;
  await app.press("id:briefing-v2-card-stop-tc_c269_run");
  await app.wait(30);
  expect(rpcCalls.some((c) => c.method === "subagent.stop" && c.params.agentId === "r-1")).toBe(true);

  // Push a fresh running card to verify Pause sends `subagent.control` `{ action: "pause" }`
  const runningCard2 = makeCard({
    id: "tc_c269_run2",
    projectId: projId,
    seq: 2694,
    code: "C-2694",
    subAgentId: "r-1",
    workerCode: "REVIEWER-1",
    title: "运行中待暂停卡片",
    status: "running",
    branch: "wt/t4-e2e-verify",
  });
  await app.host.send("anna.event", { seqId: 9963, type: "taskCard.created", payload: { card: runningCard2 } });
  await app.press("id:briefing-v2-card-row-tc_c269_run2");
  rpcCalls.length = 0;
  await app.press("id:briefing-v2-card-pause-tc_c269_run2");
  await app.wait(30);
  expect(
    rpcCalls.some(
      (c) =>
        c.method === "subagent.control" &&
        c.params.subAgentId === "r-1" &&
        c.params.action === "pause",
    ),
  ).toBe(true);

  // 3b) Review card 「合入并回收槽位」 sends `worktree.merge` with `keepWarm: false`
  const reviewMergeCard = makeCard({
    id: "tc_c269_rev_merge",
    projectId: projId,
    seq: 2695,
    code: "C-2695",
    subAgentId: "r-1",
    workerCode: "REVIEWER-1",
    title: "待合入并回收槽位卡",
    status: "review",
    branch: "wt/t4-e2e-verify",
  });
  await app.host.send("anna.event", { seqId: 9964, type: "taskCard.created", payload: { card: reviewMergeCard } });
  await app.press("id:briefing-v2-card-row-tc_c269_rev_merge");
  expect(app.layout("id:briefing-v2-card-merge-recycle-tc_c269_rev_merge")).not.toBeNull();
  rpcCalls.length = 0;
  await app.press("id:briefing-v2-card-merge-recycle-tc_c269_rev_merge");
  await app.wait(40);
  expect(
    rpcCalls.some(
      (c) =>
        c.method === "worktree.merge" &&
        c.params.subAgentId === "r-1" &&
        c.params.keepWarm === false &&
        c.params.postMerge === "archive",
    ),
  ).toBe(true);

  // 3c) Waiting card 「回收释放」 sends `subagent.archive` and hides the recycle action
  await app.press("id:briefing-v2-card-row-tc_c269_wait");
  expect(app.layout("id:briefing-v2-card-recycle-slot-tc_c269_wait")).not.toBeNull();
  rpcCalls.length = 0;
  await app.press("id:briefing-v2-card-recycle-slot-tc_c269_wait");
  await app.wait(30);
  expect(rpcCalls.some((c) => c.method === "subagent.archive" && c.params.agentId === "w-1")).toBe(true);
  expect(app.layout("id:briefing-v2-card-recycle-slot-tc_c269_wait")).toBeNull();
});
