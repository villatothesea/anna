import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState, MemoryNodeDTO } from "../client/types";
import {
  buildMemoryEntryPresentation,
  isLongMemoryMarkdown,
  stripMemoryMarkdownForPreview,
} from "./MemoryView";

const RPC_HOST = {
  host: {
    handlers: {
      "anna.rpc": () => ({ ok: true }),
    },
  },
};

test("MemoryView helpers — stripMemoryMarkdownForPreview and short vs long folding classification", () => {
  expect(
    stripMemoryMarkdownForPreview(
      "## 改动说明\n- **MemoryView.tsx** 接入 `MarkdownMessage`\n1. 支持 [详情](https://example.com)\n```ts\nconst ok = true;\n```",
    ),
  ).toBe("改动说明 MemoryView.tsx 接入 MarkdownMessage 支持 详情 const ok = true;");

  // Short single-line plain or inline Markdown entry stays directly expanded
  const shortInline = buildMemoryEntryPresentation({
    content: "统一使用 **MarkdownMessage** 渲染 `apps/desktop/src/components/MemoryView.tsx`",
  });
  expect(shortInline.collapsible).toBe(false);
  expect(shortInline.markdown).toContain("**MarkdownMessage**");

  // Short entry with distinct title stays expanded and preserves both title & body
  const shortWithTitle = buildMemoryEntryPresentation({
    title: "缓存策略",
    content: "采用 `SQLite` 持久化",
  });
  expect(shortWithTitle.collapsible).toBe(false);
  expect(shortWithTitle.markdown).toBe("**缓存策略**\n\n采用 `SQLite` 持久化");

  // Multi-section Merged FE-WORKER handoff entry defaults to collapsed preview + full Markdown
  const mergedLong = buildMemoryEntryPresentation({
    title: "Merged FE-WORKER: 记忆页 Markdown 渲染与左栏去方块",
    content: [
      "## 核心改动",
      "- **MemoryView.tsx**：接入 `MarkdownMessage` 与 `Collapsible reveal`",
      "- **LeftSidebar.tsx**：移除子代理标题前蓝色小方块",
      "```ts",
      "export const rendered = true;",
      "```",
    ].join("\n"),
  });
  expect(mergedLong.collapsible).toBe(true);
  expect(mergedLong.title).toBe("Merged FE-WORKER: 记忆页 Markdown 渲染与左栏去方块");
  expect(mergedLong.preview).toContain("核心改动");
  expect(mergedLong.preview).toContain("MemoryView.tsx");
  expect(mergedLong.preview).not.toContain("##");
  expect(mergedLong.preview).not.toContain("**");
  expect(mergedLong.preview).not.toContain("```");
  expect(mergedLong.markdown).toContain("## 核心改动");

  // Multi-line Global Redline without explicit title extracts clean first-line title + preview
  const globalRedline = buildMemoryEntryPresentation({
    content: [
      "**便携版更新铁律**：编译与安装彻底解耦",
      "1. 编译打包由 Agent 预编译输出至 `dist/portable-ready`",
      "2. 程序端顶栏「更新」按钮仅做秒级自动安装",
      "3. 仅在 commit 变化时提示 `updateAvailable = true`",
    ].join("\n"),
  });
  expect(globalRedline.collapsible).toBe(true);
  expect(globalRedline.title).toBe("便携版更新铁律：编译与安装彻底解耦");
  expect(globalRedline.preview).toContain("dist/portable-ready");
  expect(globalRedline.preview).not.toContain("**");
  expect(globalRedline.preview).not.toContain("`");

  // Single long paragraph (> 160 chars) folds without duplicating title into preview
  const longSingleLine = "这是一条非常长的单段项目工程约束说明，".repeat(12);
  expect(isLongMemoryMarkdown(longSingleLine)).toBe(true);
  const longSinglePres = buildMemoryEntryPresentation({ content: longSingleLine });
  expect(longSinglePres.collapsible).toBe(true);
  expect(longSinglePres.title.endsWith("…")).toBe(true);
  expect(longSinglePres.preview).toBe("");
});

test("MemoryView UI — Project & Global memory render MarkdownMessage inline for short items and via Collapsible reveal for long items", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Explicitly exercise V1 fallback path (v2Memory=false) for legacy flat MemoryView Markdown rendering
  await app.host.send("anna.snapshot", {
    featureFlags: {
      v2Orchestration: false,
      v2Memory: false,
      v2ForwardCard: false,
      v2Probe: false,
    },
  });

  // 1. Seed Project Memory (`proj-app-core`) with a short Markdown rule + a long Merged FE-WORKER handoff fact
  await app.host.send("anna.event", {
    seqId: 9901,
    transient: false,
    ts: Date.now(),
    type: "memory.projectUpdated",
    projectId: "proj-app-core",
    payload: {
      projectId: "proj-app-core",
      version: 9,
      item: {
        id: "pm-short-md",
        category: "preference",
        content: "前端正文使用 **MarkdownMessage** 并链接 `apps/desktop/src/components/MemoryView.tsx`",
        createdAt: Date.now(),
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 9902,
    transient: false,
    ts: Date.now() + 10,
    type: "memory.projectUpdated",
    projectId: "proj-app-core",
    payload: {
      projectId: "proj-app-core",
      version: 10,
      item: {
        id: "pm-merged-long",
        category: "verified_fact",
        title: "Merged FE-WORKER: 记忆页 Markdown 与左栏精修",
        content: [
          "## 交付摘要",
          "- **记忆页渲染**：短条目直接展开，长条目默认折叠",
          "- 文件路径：`apps/desktop/src/components/LeftSidebar.tsx`",
          "```ts",
          "export const memoryMarkdownReady = true;",
          "```",
        ].join("\n"),
        createdAt: Date.now() + 10,
      },
    },
  });

  // V2 unified Memory tab: open ANNA Memory tab and switch scope to App-Core project memory
  await app.press("id:stage-tab-memory");
  await app.press("id:memory-scope-proj-proj-app-core");

  expect(app.layout("id:memory-view-root")).not.toBeNull();

  // Short project memory renders directly expanded via MarkdownMessage (no collapse toggle, file chip active, zero raw **)
  expect(app.layout("id:memory-pref-row-pm-short-md")).not.toBeNull();
  expect(app.layout("id:memory-entry-toggle-pm-short-md")).toBeNull();
  expect(app.layout("id:memory-entry-md-pm-short-md")).not.toBeNull();
  expect(
    app.count("id:memory-pref-row-pm-short-md >> id:md-file-link-apps_desktop_src_components_MemoryView.tsx"),
  ).toBe(1);

  // Long Merged FE-WORKER fact starts collapsed with clean stripped preview (zero raw ## / ** / ```)
  expect(app.layout("id:memory-fact-row-pm-merged-long")).not.toBeNull();
  expect(app.accessibility("id:memory-entry-toggle-pm-merged-long")?.expanded).toBe(false);
  expect(app.layout("id:memory-entry-title-pm-merged-long")).not.toBeNull();
  expect(app.layout("id:memory-entry-preview-pm-merged-long")).not.toBeNull();
  expect(app.layout("id:memory-entry-body-pm-merged-long")).toBeNull();

  const projectCollapsedTexts = app.texts().join("\n");
  expect(projectCollapsedTexts).toContain("MarkdownMessage");
  expect(projectCollapsedTexts).toContain("Merged FE-WORKER: 记忆页 Markdown 与左栏精修");
  expect(projectCollapsedTexts).toContain("交付摘要");
  expect(projectCollapsedTexts).not.toContain("**MarkdownMessage**");
  expect(projectCollapsedTexts).not.toContain("## 交付摘要");
  expect(projectCollapsedTexts).not.toContain("**记忆页渲染**");

  // Click to expand via Collapsible reveal -> full MarkdownMessage + CodeBlock + FileLinkChip appear
  await app.press("id:memory-entry-toggle-pm-merged-long");
  expect(app.accessibility("id:memory-entry-toggle-pm-merged-long")?.expanded).toBe(true);
  expect(app.layout("id:memory-entry-body-pm-merged-long")).not.toBeNull();
  expect(app.layout("id:memory-entry-md-pm-merged-long")).not.toBeNull();
  expect(app.count("id:memory-entry-body-pm-merged-long >> id:md-code-block")).toBe(1);
  expect(
    app.count("id:memory-entry-body-pm-merged-long >> id:md-file-link-apps_desktop_src_components_LeftSidebar.tsx"),
  ).toBe(1);

  const projectExpandedTexts = app.texts().join("\n");
  expect(projectExpandedTexts).toContain("记忆页渲染");
  expect(projectExpandedTexts).toContain("export const memoryMarkdownReady = true;");
  expect(projectExpandedTexts).not.toContain("## 交付摘要");
  expect(projectExpandedTexts).not.toContain("**记忆页渲染**");

  // Click again to collapse cleanly
  await app.press("id:memory-entry-toggle-pm-merged-long");
  expect(app.accessibility("id:memory-entry-toggle-pm-merged-long")?.expanded).toBe(false);
  expect(app.layout("id:memory-entry-body-pm-merged-long")).toBeNull();

  // 2. Global Memory (`ANNA` -> `stage-tab-memory`) also renders MarkdownMessage + Collapsible reveal
  await app.host.send("anna.event", {
    seqId: 9903,
    transient: false,
    ts: Date.now() + 20,
    type: "memory.globalUpdated",
    payload: {
      version: 4,
      item: {
        id: "gm-short-md",
        category: "fact",
        content: "全局事实：保持 **TYPE_SCALE** 最小 `11px`",
        createdAt: Date.now() + 20,
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 9904,
    transient: false,
    ts: Date.now() + 30,
    type: "memory.globalUpdated",
    payload: {
      version: 5,
      item: {
        id: "gm-long-redline",
        category: "redline",
        content: [
          "## 全局红线：隔离 Worktree 编码",
          "- **主控职责**：仅统筹拆解与验收，不在主分支写业务代码",
          "- **验证门禁**：交付前必须通过 `nsh check` 与 `nsh test`",
        ].join("\n"),
        createdAt: Date.now() + 30,
      },
    },
  });

  // Switch scope to Global Memory in unified MemoryView
  await app.press("id:memory-scope-global");

  // Short global fact expanded directly with MarkdownMessage
  expect(app.layout("id:memory-fact-row-gm-short-md")).not.toBeNull();
  expect(app.layout("id:memory-entry-toggle-gm-short-md")).toBeNull();
  expect(app.layout("id:memory-entry-md-gm-short-md")).not.toBeNull();

  // Long global redline collapsed by default, expands via Collapsible reveal
  expect(app.layout("id:memory-pref-row-gm-long-redline")).not.toBeNull();
  expect(app.accessibility("id:memory-entry-toggle-gm-long-redline")?.expanded).toBe(false);
  expect(app.layout("id:memory-entry-body-gm-long-redline")).toBeNull();

  const globalCollapsedTexts = app.texts().join("\n");
  expect(globalCollapsedTexts).toContain("全局红线：隔离 Worktree 编码");
  expect(globalCollapsedTexts).not.toContain("## 全局红线");
  expect(globalCollapsedTexts).not.toContain("**TYPE_SCALE**");

  await app.press("id:memory-entry-toggle-gm-long-redline");
  expect(app.accessibility("id:memory-entry-toggle-gm-long-redline")?.expanded).toBe(true);
  expect(app.layout("id:memory-entry-body-gm-long-redline")).not.toBeNull();
  expect(app.layout("id:memory-entry-md-gm-long-redline")).not.toBeNull();
  const globalExpandedTexts = app.texts().join("\n");
  expect(globalExpandedTexts).toContain("主控职责");
  expect(globalExpandedTexts).toContain("验证门禁");
  expect(globalExpandedTexts).not.toContain("## 全局红线");
  expect(globalExpandedTexts).not.toContain("**主控职责**");
});

test("MemoryView perf (chk_13) — collapsed huge Markdown mounts ZERO MarkdownMessage until expanded and switches cleanly back to Chat", async () => {
  // 1. stripMemoryMarkdownForPreview early-exits quickly on huge 30KB Markdown strings
  const hugeMd = [
    "## 超长交接日志",
    "- **核心改动**：优化记忆页渲染性能",
    ...Array.from({ length: 400 }, (_, i) => `| row-${i} | \`file_${i}.ts\` | **详情说明 ${i}** |`),
    "```ts",
    "export const hugeBlock = true;",
    "```",
  ].join("\n");
  const t0 = Date.now();
  const preview = stripMemoryMarkdownForPreview(hugeMd, 150);
  const elapsed = Date.now() - t0;
  expect(preview).toContain("超长交接日志");
  expect(preview).not.toContain("##");
  expect(elapsed).toBeLessThan(50);

  // 2. UI E2E: collapsed huge memory entry mounts ZERO MarkdownMessage until user expands it,
  //    and switching across projects + back to Chat stays responsive without losing draft
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Explicitly exercise V1 fallback path (v2Memory=false) for legacy flat MemoryView Markdown rendering
  await app.host.send("anna.snapshot", {
    featureFlags: {
      v2Orchestration: false,
      v2Memory: false,
      v2ForwardCard: false,
      v2Probe: false,
    },
  });

  await app.type("id:chat-composer-input", "切记忆再切回对话草稿");
  await app.host.send("anna.event", {
    seqId: 9910,
    transient: false,
    ts: Date.now(),
    type: "memory.projectUpdated",
    projectId: "proj-app-core",
    payload: {
      projectId: "proj-app-core",
      version: 12,
      item: {
        id: "pm-huge-lazy",
        category: "verified_fact",
        title: "超长交接记录懒加载验证",
        content: hugeMd,
        createdAt: Date.now(),
      },
    },
  });

  await app.press("id:stage-tab-memory");
  await app.press("id:memory-scope-proj-proj-app-core");
  // Collapsed state: preview text present, MarkdownMessage NOT mounted at all
  expect(app.layout("id:memory-entry-title-pm-huge-lazy")).not.toBeNull();
  expect(app.layout("id:memory-entry-preview-pm-huge-lazy")).not.toBeNull();
  expect(app.layout("id:memory-entry-body-pm-huge-lazy")).toBeNull();
  expect(app.layout("id:memory-entry-md-pm-huge-lazy")).toBeNull();

  // Expand on demand -> MarkdownMessage mounts cleanly
  await app.press("id:memory-entry-toggle-pm-huge-lazy");
  expect(app.layout("id:memory-entry-body-pm-huge-lazy")).not.toBeNull();
  expect(app.layout("id:memory-entry-md-pm-huge-lazy")).not.toBeNull();

  // Cross-project switch & return to Chat preserves draft cleanly
  await app.press("id:memory-scope-global");
  await app.press("id:stage-tab-chat");
  expect(app.value("id:chat-composer-input")).toBe("切记忆再切回对话草稿");
});

test("LeftSidebar — V2 project card collapses cleanly and sub-agent rows omit leading colored squares (running-only AnnaSpinner)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Project card header collapses/expands its sub-agent list cleanly
  expect(app.layout("id:sidebar-project-group-proj-app-core")).not.toBeNull();
  expect(app.layout("id:sidebar-project-body-proj-app-core")).not.toBeNull();
  await app.press("id:sidebar-project-collapse-proj-app-core");
  expect(app.layout("id:sidebar-project-body-proj-app-core")).toBeNull();
  await app.press("id:sidebar-project-collapse-proj-app-core");
  expect(app.layout("id:sidebar-project-body-proj-app-core")).not.toBeNull();

  // Running sub-agent displays native AnnaSpinner; non-running sub-agent omits any leading square/icon
  expect(app.layout("id:subagent-spinner-r-1")).not.toBeNull();
  expect(app.layout("id:subagent-spinner-d-1")).toBeNull();
  expect(app.layout("id:subagent-d-1")).not.toBeNull();
});

test("MemoryV2View (C-272 chk_18) — L0-L3 four-layer tree, X/8 capacity meter, layer collapse, domain/project/pool filters & search", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.press("id:stage-tab-memory");

  // 1. Renders Memory V2 four-layer tree (not legacy V1) with L0 5 / 8 capacity meter
  expect(app.layout("id:memory-v2-root")).not.toBeNull();
  expect(app.layout("id:memory-view-root")).toBeNull();
  expect(app.layout("id:memory-v2-layer-l0")).not.toBeNull();
  expect(app.layout("id:memory-v2-layer-l1")).not.toBeNull();
  expect(app.layout("id:memory-v2-layer-l2")).not.toBeNull();
  expect(app.layout("id:memory-v2-layer-l3")).not.toBeNull();
  expect(app.layout("id:memory-v2-l0-slots")).not.toBeNull();
  expect(app.shows("id:memory-v2-l0-capacity >> text:5 / 8")).toBe(true);

  // C-273: All two-line headers (top header, L0-L3 layer headers, and node rows) align leading icons to first-line title
  const headerIconBox = app.layout("id:memory-v2-header-icon")!;
  const headerTitleBox = app.layout("id:memory-v2-title")!;
  expect(Math.abs((headerIconBox.y + headerIconBox.height / 2) - (headerTitleBox.y + headerTitleBox.height / 2))).toBeLessThanOrEqual(1.5);
  expect(Math.abs(headerIconBox.y - headerTitleBox.y)).toBeLessThanOrEqual(1.5);

  for (const lv of ["l0", "l1", "l2", "l3"] as const) {
    const leadingBox = app.layout(`id:memory-v2-layer-leading-${lv}`)!;
    const titleBox = app.layout(`id:memory-v2-layer-title-${lv}`)!;
    expect(leadingBox).not.toBeNull();
    expect(titleBox).not.toBeNull();
    expect(Math.abs((leadingBox.y + leadingBox.height / 2) - (titleBox.y + titleBox.height / 2))).toBeLessThanOrEqual(1.5);
    expect(Math.abs(leadingBox.y - titleBox.y)).toBeLessThanOrEqual(1.5);
  }

  const nodeLeadingBox = app.layout("id:memory-v2-node-leading-mv2-l0-2")!;
  const nodeTitleBox = app.layout("id:memory-v2-node-title-mv2-l0-2")!;
  const nodeBodyBox = app.layout("id:memory-v2-node-body-mv2-l0-2")!;
  expect(Math.abs((nodeLeadingBox.y + nodeLeadingBox.height / 2) - (nodeTitleBox.y + nodeTitleBox.height / 2))).toBeLessThanOrEqual(1.5);
  expect(Math.abs(nodeLeadingBox.y - nodeTitleBox.y)).toBeLessThanOrEqual(1.5);
  // C-274: Body renders directly flush-left with header (no per-node collapse/indent jump)
  expect(Math.abs(nodeBodyBox.x - nodeLeadingBox.x)).toBeLessThanOrEqual(1.5);
  expect(app.layout("id:memory-v2-node-toggle-mv2-l0-2")).toBeNull();
  expect(app.layout("id:memory-v2-node-preview-mv2-l0-2")).toBeNull();

  // Rendered Markdown directly visible with zero raw Markdown markers
  const initialTexts = app.texts().join("\n");
  expect(initialTexts).toContain("L0 常驻宪法");
  expect(initialTexts).toContain("L1 领域包");
  expect(initialTexts).toContain("L2 项目专属");
  expect(initialTexts).toContain("L3 资料与经验池");
  expect(initialTexts).not.toContain("## Worktree 隔离交付铁律");
  expect(initialTexts).not.toContain("**ANNA 全局总控");

  // 2. Layer collapse & Fold All / Unfold All
  await app.press("id:memory-v2-layer-toggle-l0");
  expect(app.accessibility("id:memory-v2-layer-toggle-l0")?.expanded).toBe(false);
  expect(app.layout("id:memory-v2-layer-body-l0")).toBeNull();

  await app.press("id:memory-v2-unfold-all");
  expect(app.accessibility("id:memory-v2-layer-toggle-l0")?.expanded).toBe(true);
  expect(app.layout("id:memory-v2-layer-body-l0")).not.toBeNull();

  await app.press("id:memory-v2-fold-all");
  expect(app.layout("id:memory-v2-layer-body-l1")).toBeNull();
  expect(app.layout("id:memory-v2-layer-body-l2")).toBeNull();
  await app.press("id:memory-v2-unfold-all");

  // 3. L1 Domain filter & subgroup collapse
  expect(app.layout("id:memory-v2-domain-group-ui_dev")).not.toBeNull();
  expect(app.layout("id:memory-v2-domain-group-writing")).not.toBeNull();
  await app.press("id:memory-v2-domain-filter-ui_dev");
  expect(app.layout("id:memory-v2-domain-group-ui_dev")).not.toBeNull();
  expect(app.layout("id:memory-v2-domain-group-writing")).toBeNull();
  await app.press("id:memory-v2-domain-filter-all");
  expect(app.layout("id:memory-v2-domain-group-writing")).not.toBeNull();

  // 4. L2 Project filter
  expect(app.layout("id:memory-v2-project-group-proj-app-core")).not.toBeNull();
  expect(app.layout("id:memory-v2-project-group-proj-api-service")).not.toBeNull();
  await app.press("id:memory-v2-project-filter-proj-app-core");
  expect(app.layout("id:memory-v2-project-group-proj-app-core")).not.toBeNull();
  expect(app.layout("id:memory-v2-project-group-proj-api-service")).toBeNull();
  await app.press("id:memory-v2-project-filter-all");

  // 5. L3 Pool filter (Bookmarks vs Learnings) + search
  await app.press("id:memory-v2-pool-filter-bookmarks");
  expect(app.layout("id:memory-v2-node-row-mv2-l3-bm-1")).not.toBeNull();
  expect(app.layout("id:memory-v2-node-row-mv2-l3-learn-1")).toBeNull();
  await app.press("id:memory-v2-pool-filter-all");
  expect(app.layout("id:memory-v2-node-row-mv2-l3-learn-1")).not.toBeNull();

  await app.type("id:memory-v2-search-input", "FTS5");
  expect(app.layout("id:memory-v2-node-row-mv2-l3-bm-1")).not.toBeNull();
  expect(app.layout("id:memory-v2-node-row-mv2-l0-1")).toBeNull();
  await app.press("id:memory-v2-search-clear");
  expect(app.layout("id:memory-v2-node-row-mv2-l0-1")).not.toBeNull();
});

test("MemoryV2View (C-272 chk_19) — Markdown render on expand, create, edit/migrate layer, delete, and 0-LLM consolidate preview + apply", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.press("id:stage-tab-memory");

  // 1. L0 rich Markdown node renders directly in full via MarkdownMessage + CodeBlock (no per-node collapse toggle, zero raw ##/```)
  expect(app.layout("id:memory-v2-node-toggle-mv2-l0-2")).toBeNull();
  expect(app.layout("id:memory-v2-node-body-mv2-l0-2")).not.toBeNull();
  expect(app.layout("id:memory-v2-node-md-mv2-l0-2")).not.toBeNull();
  expect(app.count("id:memory-v2-node-body-mv2-l0-2 >> id:md-code-block")).toBe(1);
  expect(app.texts().join("\n")).toContain("bun run typecheck && nsh test");
  expect(app.texts().join("\n")).not.toContain("## Worktree 隔离交付铁律");

  // 2. Create a new L0 constitution node -> L0 count increments 5 / 8 -> 6 / 8
  await app.press("id:memory-v2-new-btn");
  expect(app.layout("id:memory-v2-create-form")).not.toBeNull();
  await app.press("id:memory-v2-create-layer-l0");
  await app.type("id:memory-v2-create-title", "禁弹窗红线");
  await app.type("id:memory-v2-create-content", "所有桌面端单测必须以 **headless** 模式运行。");
  await app.press("id:memory-v2-create-save");
  expect(app.layout("id:memory-v2-create-form")).toBeNull();
  expect(app.shows("id:memory-v2-l0-capacity >> text:6 / 8")).toBe(true);
  expect(app.texts().join("\n")).toContain("禁弹窗红线");

  // 3. Edit & migrate an existing L0 node (`mv2-l0-4`) to L1 domain `release` -> L0 drops back 6 / 8 -> 5 / 8
  await app.press("id:memory-v2-edit-btn-mv2-l0-4");
  expect(app.layout("id:memory-v2-edit-form-mv2-l0-4")).not.toBeNull();
  await app.press("id:memory-v2-edit-layer-mv2-l0-4-l1");
  await app.press("id:memory-v2-edit-domain-mv2-l0-4-release");
  await app.press("id:memory-v2-edit-save-mv2-l0-4");
  expect(app.layout("id:memory-v2-edit-form-mv2-l0-4")).toBeNull();
  expect(app.shows("id:memory-v2-l0-capacity >> text:5 / 8")).toBe(true);
  expect(app.count("id:memory-v2-domain-group-release >> id:memory-v2-node-row-mv2-l0-4")).toBe(1);

  // 4. Delete node (`mv2-l1-ops-1`) -> removed immediately from tree
  expect(app.layout("id:memory-v2-node-row-mv2-l1-ops-1")).not.toBeNull();
  await app.press("id:memory-v2-delete-btn-mv2-l1-ops-1");
  expect(app.layout("id:memory-v2-node-row-mv2-l1-ops-1")).toBeNull();

  // 5. One-click 0-LLM Consolidate: preview first (dryRun), then confirm apply -> deduplicates `mv2-l3-learn-dup`
  expect(app.layout("id:memory-v2-node-row-mv2-l3-learn-dup")).not.toBeNull();
  await app.press("id:memory-v2-consolidate-btn");
  expect(app.layout("id:memory-v2-consolidate-panel")).not.toBeNull();
  expect(app.layout("id:memory-v2-consolidate-preview-title")).not.toBeNull();
  expect(app.layout("id:memory-v2-consolidate-action-mv2-l3-learn-dup")).not.toBeNull();
  // Dry-run has NOT deleted the duplicate yet
  expect(app.layout("id:memory-v2-node-row-mv2-l3-learn-dup")).not.toBeNull();

  // Confirm apply -> duplicate removed & completion banner displayed
  await app.press("id:memory-v2-consolidate-confirm");
  expect(app.layout("id:memory-v2-consolidate-done")).not.toBeNull();
  expect(app.layout("id:memory-v2-node-row-mv2-l3-learn-dup")).toBeNull();
});

test("MemoryV2View (C-272 chk_20) — Feature Flag v2Memory=false gracefully falls back to V1 & live daemon RPC integration", async () => {
  // 1. Feature flag live toggle fallback in desktop UI
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.press("id:stage-tab-memory");
  expect(app.layout("id:memory-v2-root")).not.toBeNull();
  expect(app.layout("id:memory-view-root")).toBeNull();

  await app.host.send("anna.snapshot", {
    featureFlags: {
      v2Orchestration: false,
      v2Memory: false,
      v2ForwardCard: false,
      v2Probe: false,
    },
  });
  expect(app.layout("id:memory-v2-root")).toBeNull();
  expect(app.layout("id:memory-view-root")).not.toBeNull();
  expect(app.layout("id:memory-scope-switcher")).not.toBeNull();

  await app.host.send("anna.snapshot", {
    featureFlags: {
      v2Orchestration: true,
      v2Memory: true,
      v2ForwardCard: true,
      v2Probe: true,
    },
  });
  expect(app.layout("id:memory-v2-root")).not.toBeNull();
  expect(app.layout("id:memory-view-root")).toBeNull();

  // 2. Store daemon RPC contract (memory.v2List / v2Store / v2Update / v2Forget / v2Consolidate + v2Updated event)
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const sampleNode: MemoryNodeDTO = {
    id: "mnode-rpc-1",
    uri: "brain://l0/constitution/rpc-law",
    layer: "l0",
    scopePrefix: "brain://l0/constitution/",
    domain: null,
    projectId: null,
    pluginId: null,
    category: "redline",
    title: "RPC 联调测试红线",
    content: "通过 `memory.v2List` 加载真实节点。",
    summary: null,
    tags: ["rpc"],
    source: "anna",
    sourceRef: null,
    confidence: 1,
    hitCount: 2,
    lastHitAt: null,
    supersededBy: null,
    expiresAt: null,
    isActive: true,
    createdAt: 1000,
    updatedAt: 2000,
  };

  const fakeClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    connect: async (onState: (s: DaemonConnectionState) => void) => {
      onState("connected");
      return "connected" as const;
    },
    disconnect: () => {},
    sendRpc: (method: string, params: Record<string, unknown>) => {
      rpcCalls.push({ method, params });
      return true;
    },
    callRpc: async (method: string, params: Record<string, unknown> = {}) => {
      rpcCalls.push({ method, params });
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 1,
          port: 48219,
          instanceId: "inst-mem-v2",
          currentSeqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "antigravity", globalMemoryVersion: 1 },
            projects: [],
            botGroups: [],
            recentAnnaMessages: [],
            pendingDecisions: [],
            globalMemory: [],
          },
        };
      }
      if (method === "memory.v2List") {
        return { nodes: [sampleNode], total: 1, l0Count: 1, l0Max: 8, v2Enabled: true };
      }
      if (method === "memory.v2Store") {
        return {
          node: { ...sampleNode, id: "mnode-rpc-2", title: String(params.title ?? "") },
          demotedFromL0: false,
          l0Count: 2,
          l0Max: 8,
        };
      }
      if (method === "memory.v2Update") {
        return {
          node: { ...sampleNode, layer: "l1", domain: "coding", uri: "brain://domain/coding/rpc-law" },
          demotedFromL0: false,
          moved: true,
          l0Count: 1,
          l0Max: 8,
        };
      }
      if (method === "memory.v2Forget") {
        return { forgotten: true, id: String(params.id ?? ""), l0Count: 1, l0Max: 8 };
      }
      if (method === "memory.v2Consolidate") {
        return {
          dryRun: Boolean(params.dryRun),
          expiredCount: 0,
          supersededCount: 0,
          dedupedCount: 1,
          l0DemotedCount: 0,
          durationMs: 1.2,
          actions: [],
          l0Count: 1,
          l0Max: 8,
        };
      }
      return {};
    },
  } as unknown as AnnaClient;

  const store = createAnnaStore({ demoMode: false, client: fakeClient });
  await store.connectDaemon();
  await store.loadMemoryV2();
  expect(store.memoryV2Nodes().length).toBe(1);
  // Hot re-call within 15s TTL does NOT trigger redundant RPC
  const listCountBefore = rpcCalls.filter((c) => c.method === "memory.v2List").length;
  await store.loadMemoryV2();
  expect(rpcCalls.filter((c) => c.method === "memory.v2List").length).toBe(listCountBefore);

  await store.storeMemoryV2Node({ layer: "l0", title: "新规", content: "正文" });
  expect(store.memoryV2Nodes().length).toBe(2);
  await store.updateMemoryV2Node({ id: "mnode-rpc-1", layer: "l1", domain: "coding" });
  expect(store.memoryV2Nodes().find((n) => n.id === "mnode-rpc-1")?.layer).toBe("l1");
  const dryRes = await store.consolidateMemoryV2({ dryRun: true });
  expect(dryRes?.dedupedCount).toBe(1);
  await store.forgetMemoryV2Node("mnode-rpc-2");
  expect(store.memoryV2Nodes().length).toBe(1);
  store.disposeConnection();
});
