import { expect, open, test } from "nsh/test";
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
