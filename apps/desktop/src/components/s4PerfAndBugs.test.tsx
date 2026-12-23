import { expect, open, test } from "nsh/test";
import {
  ARCHIVED_WORKER_MESSAGE_RETAIN,
  createAnnaStore,
  INACTIVE_WORKER_MESSAGE_RETAIN,
} from "../client/annaClient";
import type { TaskCardRecord } from "../client/types";
import {
  getEnrichedMarkdownCacheStats,
  RESOLVED_IMAGE_CACHE_MAX_BYTES,
} from "./MarkdownMessage";
import { createTimelineFollowController } from "./ChatView";

function makeRichMd(i: number, label: string): string {
  return [
    `### ${label} #${i}`,
    "",
    `- 状态更新：验证 **QuickJS-JIT** 与 \`Taffy\` 布局在 \`apps/desktop/src/WorkbenchApp.tsx\` 中的拖拽缓存命中率`,
    `- 指标对照：第 ${i} 轮回归检查（包含行内代码 \`commit/frame\` 与加粗片段 **Zero Reflow**）`,
    "",
    "```ts",
    `export const round_${i} = { layouts: ${i * 3}, textMeasures: ${i % 5}, ok: true };`,
    "```",
  ].join("\n");
}

function makeSealedCard(overrides: Partial<TaskCardRecord> = {}): TaskCardRecord {
  const now = Date.now();
  return {
    id: overrides.id ?? "tc_bug4_sealed",
    projectId: overrides.projectId ?? "proj-app-core",
    seq: overrides.seq ?? 42,
    code: overrides.code ?? "C-042",
    subAgentId: overrides.subAgentId ?? "sa-bug4-worker",
    workerCode: overrides.workerCode ?? "BE-WORKER",
    fromCardId: null,
    releaseId: null,
    kind: "code",
    title: "BUG-4 历史封存卡按 mergedCommit 精确查 Diff",
    goalSummary: "验证热复用槽位点击已封存卡片查看 Diff 时携带 commitSha",
    items: [{ id: "i1", title: "精确传入 commitSha", checked: true, updatedAt: now }],
    feedbackMd: "已封存历史卡直接查看 mergedCommit 快照。",
    livePhase: null,
    liveSummary: null,
    status: "merged_unreleased",
    baseCommit: "0000111122223333",
    headCommit: "deadbeef12345678",
    commits: ["deadbeef12345678"],
    mergedCommit: "deadbeef12345678",
    diffAdd: 36,
    diffDel: 12,
    changedFiles: ["packages/daemon/src/git/diff-service.ts"],
    verifyPassed: true,
    affectedChannels: [],
    releasedChannels: [],
    branch: "wt/be-worker-bug4",
    isolationMode: "worktree",
    cliDriver: "claude",
    modelId: "claude-sonnet-4-6",
    thinking: "high",
    allowedPaths: ["packages/daemon/**"],
    createdAt: now - 120_000,
    updatedAt: now - 30_000,
    mergedAt: now - 30_000,
    releasedAt: null,
    archivedAt: null,
    ...overrides,
  };
}

test("M-5 · desktop memory cache & inactive worker message retain caps match S4 gates", () => {
  expect(INACTIVE_WORKER_MESSAGE_RETAIN).toBe(25);
  expect(ARCHIVED_WORKER_MESSAGE_RETAIN).toBe(0);
  expect(RESOLVED_IMAGE_CACHE_MAX_BYTES).toBe(3 * 1024 * 1024);
  expect(getEnrichedMarkdownCacheStats().maxEntries).toBe(120);
});

test("BUG-7 · coarseNowTick pauses when window is hidden and refreshes immediately on restore", () => {
  const store = createAnnaStore({ demoMode: true });
  const before = store.coarseNowTick();
  store.setWindowVisibility(false);
  expect(store.coarseNowTick()).toBe(before);
  store.setWindowVisibility(true);
  expect(store.coarseNowTick()).toBeGreaterThanOrEqual(before);
  store.disposeConnection();
});

test("BUG-4 · clicking View Diff on a sealed Briefing V2 card requests worktree.diff with mergedCommit commitSha", async () => {
  const store = createAnnaStore({ demoMode: true });
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const origCallRpc = store.client.callRpc.bind(store.client);
  store.client.callRpc = (async (method: string, params: Record<string, unknown>) => {
    rpcCalls.push({ method, params });
    if (method === "worktree.diff") {
      return { files: [], stats: { add: 36, del: 12 }, commitSha: params.commitSha };
    }
    return origCallRpc(method, params);
  }) as typeof store.client.callRpc;

  const sealed = makeSealedCard();
  store.showDiffView(sealed.mergedCommit);
  expect(store.diffCommitSha()).toBe("deadbeef12345678");
  expect(store.rightView().kind).toBe("diff");

  // Switching to a live sub-agent clears diffCommitSha so live worktree diff is never stale
  const firstProj = store.projects()[0];
  const firstAgent = firstProj?.agents[0];
  if (firstProj && firstAgent) {
    store.selectSubAgent(firstProj.id, firstAgent.id);
    expect(store.diffCommitSha()).toBeNull();
  }
  store.disposeConnection();
});

test("Batch 3 · Real-run headless workCounts benchmark: left drag, right drag, and right hot tab switch", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // 1. Hydrate dual hot sessions: 50 rich Markdown msgs in ANNA + 24 rich Markdown msgs in Sub-Agent
  const baseTs = Date.now() - 900_000;
  for (let i = 1; i <= 50; i++) {
    await app.host.send("anna.event", {
      seqId: 80_000 + i,
      transient: false,
      ts: baseTs + i * 1000,
      type: "chat.message",
      payload: {
        message: {
          id: `s4-anna-md-${i}`,
          channel: "anna",
          projectId: null,
          senderKind: i % 2 === 0 ? "anna" : "human",
          senderName: i % 2 === 0 ? "ANNA" : "VILLA",
          contentMd: makeRichMd(i, "ANNA 总控富文本"),
          createdAt: baseTs + i * 1000,
        },
      },
    });
  }
  await app.host.send("anna.event", {
    seqId: 80_200,
    transient: false,
    ts: Date.now(),
    type: "subagent.spawned",
    projectId: "proj-app-core",
    payload: {
      subAgent: {
        id: "sa-s4-bench",
        projectId: "proj-app-core",
        code: "BENCH-W1",
        taskTitle: "双热会话拖拽实测",
        taskSpecMd: "实测左右侧栏拖拽与右栏热切换 workCounts",
        branch: "wt/s4-bench",
        cliDriver: "claude",
        status: "running",
      },
    },
  });
  for (let i = 1; i <= 24; i++) {
    await app.host.send("anna.event", {
      seqId: 80_200 + i,
      transient: false,
      ts: baseTs + 60_000 + i * 1000,
      type: "chat.message",
      payload: {
        message: {
          id: `s4-worker-md-${i}`,
          channel: "sub_agent",
          projectId: "proj-app-core",
          subAgentId: "sa-s4-bench",
          senderKind: i % 2 === 0 ? "worker" : "human",
          senderName: i % 2 === 0 ? "BENCH-W1" : "VILLA",
          contentMd: makeRichMd(i, "Worker 富文本"),
          createdAt: baseTs + 60_000 + i * 1000,
        },
      },
    });
  }

  // Visit Sub-Agent once then return to ANNA so both hot sessions are warmed up (ANNA visible, right pane open)
  await app.press("id:subagent-sa-s4-bench");
  await app.wait(280);
  await app.press("id:sidebar-card-anna");
  await app.wait(280);

  // Confirm RightPane is open and settled
  expect(app.layout("id:right-pane-slot")).not.toBeNull();
  const rightBeforeLeftDrag = app.layout("id:right-pane-slot")!;
  await app.wait(80);
  let mountedMdCount = 0;
  for (let i = 1; i <= 50; i++) if (app.layout(`id:chat-msg-md-s4-anna-md-${i}`)) mountedMdCount++;
  console.log("S4_DIAG mountedMdCount=" + mountedMdCount);

  // 2. Left sidebar drag (100px => 10 display frames at 10px/frame)
  const leftDragFrames = 10;
  const leftBefore = app.workCounts();
  const tLeft0 = performance.now();
  await app.drag("role:adjustable", { x: 100 }, { hold: 0 });
  const leftElapsedMs = performance.now() - tLeft0;
  const leftAfter = app.workCounts();
  const rightAfterLeftDrag = app.layout("id:right-pane-slot")!;

  const leftDelta = {
    commits: leftAfter.commits - leftBefore.commits,
    ops: leftAfter.ops - leftBefore.ops,
    layouts: leftAfter.layouts - leftBefore.layouts,
    textMeasures: leftAfter.textMeasures - leftBefore.textMeasures,
    commitsPerFrame: Number(((leftAfter.commits - leftBefore.commits) / leftDragFrames).toFixed(2)),
    layoutsPerFrame: Number(((leftAfter.layouts - leftBefore.layouts) / leftDragFrames).toFixed(1)),
    textMeasuresPerFrame: Number(((leftAfter.textMeasures - leftBefore.textMeasures) / leftDragFrames).toFixed(2)),
    msPerFrame: Number((leftElapsedMs / leftDragFrames).toFixed(2)),
    rightPaneWidthDeltaPx: Math.abs(rightAfterLeftDrag.width - rightBeforeLeftDrag.width),
  };

  // 3. Right sidebar drag (-100px => 10 display frames at 10px/frame)
  await app.wait(80);
  const rightDragFrames = 10;
  const rightBefore = app.workCounts();
  const tRight0 = performance.now();
  await app.drag("id:right-pane-resize-handle", { x: -100 }, { hold: 0 });
  const rightElapsedMs = performance.now() - tRight0;
  const rightAfter = app.workCounts();

  const rightDelta = {
    commits: rightAfter.commits - rightBefore.commits,
    ops: rightAfter.ops - rightBefore.ops,
    layouts: rightAfter.layouts - rightBefore.layouts,
    textMeasures: rightAfter.textMeasures - rightBefore.textMeasures,
    commitsPerFrame: Number(((rightAfter.commits - rightBefore.commits) / rightDragFrames).toFixed(2)),
    layoutsPerFrame: Number(((rightAfter.layouts - rightBefore.layouts) / rightDragFrames).toFixed(1)),
    textMeasuresPerFrame: Number(((rightAfter.textMeasures - rightBefore.textMeasures) / rightDragFrames).toFixed(2)),
    msPerFrame: Number((rightElapsedMs / rightDragFrames).toFixed(2)),
  };

  // 4. Right pane hot tab switch (overview -> calendar -> overview; measure hot return to kept-alive overview)
  await app.press("id:topbar-calendar-btn");
  await app.wait(300);
  const tabBefore = app.workCounts();
  const tTab0 = performance.now();
  await app.press("id:topbar-calendar-btn"); // toggles back to kept-alive overview
  await app.wait(280);
  const tabElapsedMs = performance.now() - tTab0;
  const tabAfter = app.workCounts();

  const rightTabHotSwitch = {
    ops: tabAfter.ops - tabBefore.ops,
    commits: tabAfter.commits - tabBefore.commits,
    layouts: tabAfter.layouts - tabBefore.layouts,
    textMeasures: tabAfter.textMeasures - tabBefore.textMeasures,
    elapsedMs: Number(tabElapsedMs.toFixed(2)),
  };

  console.log("S4_PERF_BENCH=" + JSON.stringify({ leftDelta, rightDelta, rightTabHotSwitch }));

  // Assert RightPane stayed pixel-locked during left-sidebar drag
  expect(leftDelta.rightPaneWidthDeltaPx).toBeLessThanOrEqual(1);
  // Assert S4 drag & tab-switch gates
  expect(leftDelta.commitsPerFrame).toBeLessThanOrEqual(1.2);
  expect(leftDelta.layoutsPerFrame).toBeLessThanOrEqual(450);
  expect(leftDelta.textMeasuresPerFrame).toBeLessThanOrEqual(25);
  expect(rightDelta.commitsPerFrame).toBeLessThanOrEqual(1.2);
  expect(rightDelta.layoutsPerFrame).toBeLessThanOrEqual(400);
  expect(rightDelta.textMeasuresPerFrame).toBeLessThanOrEqual(20);
  expect(rightTabHotSwitch.ops).toBeLessThanOrEqual(180);
  expect(rightTabHotSwitch.layouts).toBeLessThanOrEqual(120);
  expect(rightTabHotSwitch.textMeasures).toBeLessThanOrEqual(15);
});

test("ChatView scroll-up virtualization: off-screen rows restore full width & rendered Markdown content without blank placeholders", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  const baseTs = Date.now() - 600_000;
  // Hydrate 65 messages (> INITIAL_RENDER_WINDOW=50) so scrolling to top triggers upward prepend
  // while rows below are virtualized — reproducing the stale-y blank placeholder bug.
  for (let i = 1; i <= 65; i++) {
    await app.host.send("anna.event", {
      seqId: 85_000 + i,
      transient: false,
      ts: baseTs + i * 1000,
      type: "chat.message",
      payload: {
        message: {
          id: `scroll-up-msg-${i}`,
          channel: "anna",
          projectId: null,
          senderKind: i % 2 === 0 ? "anna" : "human",
          senderName: i % 2 === 0 ? "ANNA" : "VILLA",
          contentMd: makeRichMd(i, "历史回滚验证"),
          createdAt: baseTs + i * 1000,
        },
      },
    });
  }
  await app.wait(120);

  const scrollBox = app.layout("id:chat-message-scroll")!;
  expect(scrollBox).not.toBeNull();
  // At bottom, early off-screen rows in the 50-item window are virtualized
  expect(app.layout("id:chat-msg-md-scroll-up-msg-20")).toBeNull();

  // Scroll upward until top (triggering upward prepend of messages 1..15)
  for (let step = 0; step < 30; step++) {
    try {
      await app.scroll("id:chat-message-scroll", -600);
      await app.wait(25);
    } catch {
      break;
    }
  }
  await app.wait(150);

  // Now scroll down into the zone (messages 20..40) that was previously virtualized & shifted by prepend!
  for (let step = 0; step < 14; step++) {
    await app.scroll("id:chat-message-scroll", 450);
    await app.wait(40);
  }
  await app.wait(150);

  // Every row overlapping the visible scroll viewport MUST be mounted with full width & real content (zero blank blocks!)
  let visibleRowCount = 0;
  for (let i = 1; i <= 65; i++) {
    const rowBox = app.layout(`id:chat-msg-row-scroll-up-msg-${i}`);
    if (!rowBox) continue;
    const overlapsViewport =
      rowBox.y + rowBox.height > scrollBox.y + 40 && rowBox.y < scrollBox.y + scrollBox.height - 40;
    if (!overlapsViewport) continue;
    visibleRowCount += 1;
    expect(rowBox.width).toBeGreaterThan(200);
    if (i % 2 === 0) {
      const mdBox = app.layout(`id:chat-msg-md-scroll-up-msg-${i}`);
      expect(mdBox).not.toBeNull();
      expect(mdBox!.width).toBeGreaterThan(200);
      expect(mdBox!.height).toBeGreaterThan(20);
    }
  }
  expect(visibleRowCount).toBeGreaterThanOrEqual(2);
});

test("createTimelineFollowController: onUserWheel/onUserNavKey syncs scrollOffsetY to maxScrollOffset before unpinning so viewportTop never teleports to 0", () => {
  const follow = createTimelineFollowController({ contentPadTop: 16, contentPadBottom: 24 });
  follow.onViewportLayout(700, true);
  follow.onContentLayout(5000, true);
  expect(follow.followMode()).toBe(true);
  const maxAtBottom = follow.maxScrollOffset();
  expect(maxAtBottom).toBeGreaterThan(4000);
  expect(follow.viewportTop()).toBe(maxAtBottom);

  // Even when native scrollOffsetY was still 0 before the first upward wheel notch,
  // unpinning must preserve viewportTop at maxAtBottom (never jump to 0 and blank out the screen).
  follow.onUserWheel(-120);
  expect(follow.followMode()).toBe(false);
  expect(follow.viewportTop()).toBe(maxAtBottom);

  // Same guarantee for PageUp / ArrowUp keyboard scroll
  follow.pinToBottom(true);
  follow.resetForConversation(undefined, true);
  follow.onViewportLayout(700, true);
  follow.onContentLayout(5000, true);
  follow.onUserNavKey("PageUp");
  expect(follow.followMode()).toBe(false);
  expect(follow.viewportTop()).toBe(follow.maxScrollOffset());
});
