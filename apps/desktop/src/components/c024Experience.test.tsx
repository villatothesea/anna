import "../client/registerDemoFixtures";
import { expect, open, test } from "nsh/test";
import {
  findHexColorSpans,
  matchExactHexColor,
  resolveHexColorChipStyle,
} from "../../../../packages/shared/src/hex-color";
import { buildChronologicalArchiveEntries } from "../../../../packages/shared/src/briefing-state";
import { createAnnaStore } from "../client/annaClient";
import { buildEnrichedMarkdownDocument, clearEnrichedMarkdownCache } from "./MarkdownMessage";

test("Hex color detector & WCAG contrast: matches #RRGGBB in prose/inline-code while excluding URL anchors and pure numeric IDs", () => {
  const spans = findHexColorSpans(
    "主色 #F2EFE1 与辅色 #677F70，纯黑 #000000，但忽略工单 #123456、链接 https://example.com/a#abcdef、锚点 doc.md#deadbe、以及 8 位哈希 #deadbeef。",
  );
  expect(spans.map((s) => s.hex)).toEqual(["#F2EFE1", "#677F70", "#000000"]);

  expect(matchExactHexColor("#F2EFE1")?.hex).toBe("#F2EFE1");
  expect(matchExactHexColor("  #677f70 ")?.hex).toBe("#677F70");
  expect(matchExactHexColor("#333333")?.hex).toBe("#333333");
  expect(matchExactHexColor("#123456")).toBeNull();
  expect(matchExactHexColor("color: #F2EFE1")).toBeNull();

  // WCAG optimal contrast on light cream vs dark slate vs pure black/white
  const cream = resolveHexColorChipStyle("#F2EFE1");
  expect(cream.isLight).toBe(true);
  expect(cream.textColor).toBe("#111418");

  const sage = resolveHexColorChipStyle("#677F70");
  expect(sage.isLight).toBe(false);
  expect(sage.textColor).toBe("#FFFFFF");

  const black = resolveHexColorChipStyle("#000000");
  expect(black.isLight).toBe(false);
  expect(black.textColor).toBe("#FFFFFF");

  const white = resolveHexColorChipStyle("#FFFFFF");
  expect(white.isLight).toBe(true);
  expect(white.textColor).toBe("#111418");

  // Enriched Markdown AST converts prose & standalone inline code into custom hexColor nodes,
  // while leaving fenced code blocks and URLs completely untouched!
  clearEnrichedMarkdownCache();
  const { doc } = buildEnrichedMarkdownDocument(
    "色板 #F2EFE1 和 `#677F70`，链接 [doc](https://example.com/#abcdef)，工单 #123456\n\n```css\ncolor: #AABBCC;\n```",
  );
  const para = doc.blocks[0]!;
  expect(para.type).toBe("paragraph");
  if (para.type === "paragraph") {
    const hexNodes = para.content.filter(
      (n) => n.type === "custom" && n.name === "hexColor",
    );
    expect(hexNodes.map((n) => (n.type === "custom" ? n.attributes?.hex : ""))).toEqual([
      "#F2EFE1",
      "#677F70",
    ]);
  }
  const codeBlock = doc.blocks[1]!;
  expect(codeBlock.type).toBe("codeBlock");
});

test("Chronological archive sorting places newest archived releases and routine cards first in unified timeline", () => {
  const entries = buildChronologicalArchiveEntries(
    [
      { id: "rel_old", projectId: "p1", seq: 1, releasedAt: 1_000, archivedAt: 1_500 },
      { id: "rel_new", projectId: "p2", seq: 2, releasedAt: 5_000, archivedAt: 5_500 },
    ],
    [
      { id: "card_mid", projectId: "p1", seq: 3, archivedAt: 3_000 },
    ],
  );
  expect(entries.map((e) => e.id)).toEqual(["rel:rel_new", "card:card_mid", "rel:rel_old"]);
});

test("UI E2E: Multi-select release batch, chronological archive, archived deliverables sink & NewAgent smart direct default + auto-focus", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 920,
    platform: "windows",
  });
  const projId = "proj-app-core";
  const now = Date.now();

  // 1. Configure multi-channel release profiles + pending card + archived items + archived-only deliverable
  await app.host.send("anna.event", {
    seqId: 9901,
    type: "project.updated",
    payload: {
      project: {
        id: projId,
        name: "App-Core",
        slug: "app-core",
        rootPath: "E:\\Workspace\\app-core",
        botKind: "dev",
        isGitRepo: true,
        releaseProfiles: [
          { id: "dev-preview", name: "DEV 预览构建", mode: "script", kind: "preview", settlesCards: false },
          { id: "local", name: "Local Full", mode: "agent", kind: "local", settlesCards: true },
          { id: "public", name: "Public", mode: "agent", kind: "public", settlesCards: true },
        ],
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9902,
    type: "taskCard.created",
    payload: {
      card: {
        id: "tc_batch_1",
        projectId: projId,
        seq: 30,
        code: "C-030",
        subAgentId: "d-1",
        workerCode: "FE-WORKER",
        fromCardId: null,
        kind: "code",
        title: "多通道批量顺发验证",
        goalSummary: null,
        items: [{ id: "chk_1", title: "校验", checked: true, updatedAt: now }],
        feedbackMd: null,
        status: "merged_unreleased",
        livePhase: null,
        liveSummary: null,
        branch: "wt/batch",
        baseCommit: "aaaa1111",
        headCommit: "bbbb2222",
        mergedCommit: "cccc3333",
        commits: ["cccc3333"],
        changedFiles: ["apps/desktop/src/App.tsx"],
        diffAdd: 20,
        diffDel: 4,
        affectedChannels: [],
        releasedChannels: [],
        releaseId: null,
        createdAt: now - 30_000,
        updatedAt: now - 10_000,
        mergedAt: now - 10_000,
        releasedAt: null,
        archivedAt: null,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9903,
    type: "taskCard.created",
    payload: {
      card: {
        id: "tc_arch_mid",
        projectId: projId,
        seq: 28,
        code: "C-028",
        subAgentId: null,
        workerCode: "FE-WORKER",
        fromCardId: null,
        kind: "non_code",
        title: "较新的日常归档",
        goalSummary: null,
        items: [],
        feedbackMd: null,
        status: "archived",
        livePhase: null,
        liveSummary: null,
        branch: null,
        baseCommit: null,
        headCommit: null,
        mergedCommit: null,
        commits: [],
        changedFiles: [],
        diffAdd: 0,
        diffDel: 0,
        affectedChannels: [],
        releasedChannels: [],
        releaseId: null,
        createdAt: now - 50_000,
        updatedAt: now - 20_000,
        mergedAt: null,
        releasedAt: null,
        archivedAt: now - 20_000,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9904,
    type: "deliverable.updated",
    payload: {
      deliverables: [
        {
          id: "deliv_only_arch",
          projectId: projId,
          title: "历史交付文档",
          path: "E:\\Docs\\spec.md",
          kind: "doc",
          status: "archived",
          viewedAt: now - 40_000,
          archivedAt: now - 30_000,
          createdAt: now - 60_000,
          updatedAt: now - 30_000,
        },
      ],
    },
  });

  // Verify Archived Decisions section is gone & Archived-only Deliverables sunk BELOW Historical Archive!
  expect(app.layout("id:overview-section-archived-decisions")).toBeNull();
  const archiveBox = app.layout("id:briefing-v2-archive-section");
  const sunkDeliverablesSlot = app.layout("id:overview-archived-deliverables-slot");
  expect(archiveBox).not.toBeNull();
  expect(sunkDeliverablesSlot).not.toBeNull();
  expect(sunkDeliverablesSlot!.y).toBeGreaterThanOrEqual(archiveBox!.y + archiveBox!.height - 2);

  // Open horizontal Release Matrix pane (C-292: click row body), verify TWO formal channels (Local Full + Public) pre-checked, confirm batch release!
  await app.press(`id:briefing-v2-pending-release-project-${projId}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  expect(app.accessibility("id:release-matrix-channel-row-local")?.checked).toBe("true");
  expect(app.accessibility("id:release-matrix-channel-row-public")?.checked).toBe("true");
  await app.press("id:release-matrix-preview-confirm-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-confirm-sheet") !== null);
  await app.press("id:release-matrix-confirm-execute-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-feedback") !== null);
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-settled-releases") !== null);

  // 2. Open NewAgentModal on non-git project (`isGitRepo: false`): defaults to Direct Workspace (`direct`)!
  await app.host.send("anna.event", {
    seqId: 9909,
    type: "project.updated",
    payload: {
      project: {
        id: projId,
        name: "App-Core",
        slug: "app-core",
        rootPath: "E:\\Workspace\\app-core",
        botKind: "dev",
        isGitRepo: false,
      },
    },
  });
  await app.press(`id:sidebar-project-add-agent-${projId}`);
  expect(app.layout("id:modal-new-agent-card")).not.toBeNull();
  expect(app.layout("id:new-agent-isolation-direct")).not.toBeNull();
  await app.type("id:new-agent-code-input", "AUTO-FOCUS-1");
  await app.press("id:new-agent-confirm-btn");
  await app.waitUntil(() => app.layout("id:modal-new-agent-card") === null);

  // Newly created Agent is immediately selected & visible in center chat + highlighted in LeftSidebar!
  const textsAfterSpawn = app.texts().join("\n");
  expect(textsAfterSpawn).toContain("AUTO-FOCUS-1");
});

test("Store unit: createProjectAgent auto-switches talkLevel to agent, centerTab to chat, and expands collapsed parent group", async () => {
  const store = createAnnaStore({ demoMode: true });
  store.selectGlobalAnna();
  store.centerTab.set("terminal");
  expect(store.talkLevel()).toBe("global");
  expect(store.centerTab()).toBe("terminal");

  const res = await store.createProjectAgent({
    projectId: "proj-app-core",
    code: "DIRECT-99",
    isolationMode: "direct",
    bypassOrchestrator: true,
  });
  expect(res.ok).toBe(true);
  if (res.ok) {
    expect(store.talkLevel()).toBe("agent");
    expect(store.centerTab()).toBe("chat");
    expect(store.activeProjectId()).toBe("proj-app-core");
    expect(store.activeAgent().id).toBe(res.agentId);
    expect(store.activeAgent().code).toBe("DIRECT-99");
  }
});
