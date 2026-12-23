import { expect, open, test } from "nsh/test";
import {
  COMPOSER_DRAFTS_STORAGE_KEY,
  parsePersistedComposerDrafts,
  resolveComposerDraftKey,
} from "../client/composerBridge";
import {
  classifyCrossSessionMessage,
  hasInitialDispatchMessageInList,
  stripMarkdownSyntaxForPreview,
} from "./ChatView";
import {
  buildEnrichedMarkdownDocument,
  isBareCodeFilename,
} from "./MarkdownMessage";

const RPC_HOST = {
  host: {
    handlers: {
      "anna.rpc": () => ({ ok: true }),
    },
  },
};

test("Item 1 — LeftSidebar project group shows live streaming spinner & global pulse count while active", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Simulate active streaming on App-Core while viewing ANNA global stream
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-bot-row-spin",
        scope: { kind: "bot", id: "proj-app-core", name: "App-Core", projectId: "proj-app-core" },
        cli: "claude",
        startedAt: Date.now(),
        endedAt: null,
        status: "running",
        stepCount: 0,
        toolCallCount: 0,
        durationMs: null,
      },
    },
  });

  // Global ANNA pulse & running sub-agent spinner stay alive
  expect(app.layout("id:sidebar-anna-spinner")).not.toBeNull();
  expect(app.layout("id:subagent-spinner-r-1")).not.toBeNull();
});

test("Item 3 — MarkdownMessage bare code/script filename matching with false-positive guards", () => {
  // Valid candidate filenames vs rejected non-filenames
  expect(isBareCodeFilename("App.test.tsx")).toBe(true);
  expect(isBareCodeFilename("package-portable.ps1")).toBe(true);
  expect(isBareCodeFilename("nsh.json")).toBe(true);
  expect(isBareCodeFilename("Cargo.toml")).toBe(true);
  expect(isBareCodeFilename("0.9.0")).toBe(false);
  expect(isBareCodeFilename("e.value")).toBe(false);
  expect(isBareCodeFilename("scripts/package-portable.ps1")).toBe(false);

  const mockFiles: Record<string, string> = {
    "app.test.tsx": "C:\\workspace\\project\\apps\\desktop\\App.test.tsx",
    "package-portable.ps1": "C:\\workspace\\project\\scripts\\package-portable.ps1",
  };
  const resolveBareFile = (name: string) => mockFiles[name.toLowerCase()] ?? null;

  const md =
    "更新了 `App.test.tsx`、package-portable.ps1，跳过不存在的 `ghost.ts`、版本号 `0.9.0` 与属性名 `e.value`。";
  const { doc } = buildEnrichedMarkdownDocument(md, {
    basePath: "C:\\workspace\\project",
    resolveBareFile,
  });

  const para = doc.blocks[0];
  expect(para?.type).toBe("paragraph");
  const inlines = para && para.type === "paragraph" ? para.content : [];

  const fileLinks = inlines.filter((n) => n.type === "custom" && n.name === "fileLink");
  expect(fileLinks.length).toBe(2);
  expect(fileLinks[0]?.type === "custom" ? fileLinks[0].attributes?.label : "").toBe("App.test.tsx");
  expect(fileLinks[0]?.type === "custom" ? fileLinks[0].attributes?.path : "").toBe(
    "C:\\workspace\\project\\apps\\desktop\\App.test.tsx",
  );
  expect(fileLinks[1]?.type === "custom" ? fileLinks[1].attributes?.label : "").toBe(
    "package-portable.ps1",
  );
  expect(fileLinks[1]?.type === "custom" ? fileLinks[1].attributes?.path : "").toBe(
    "C:\\workspace\\project\\scripts\\package-portable.ps1",
  );

  // Unmatched file, version number, and property access stay plain inline code
  const inlineCodes = inlines.filter((n) => n.type === "code").map((n) => (n.type === "code" ? n.code : ""));
  expect(inlineCodes).toEqual(["ghost.ts", "0.9.0", "e.value"]);
});

test("Item 4 — Composer Shift+Enter auto-numbering works reliably via onChange newline detection", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.type("id:chat-composer-input", "1. 第一项任务");
  // Simulate direct newline insertion (covers nsh 0.9.0 GPUI multiline Input where Shift+Enter inserts \n directly)
  await app.type("id:chat-composer-input", "\n");
  expect(app.value("id:chat-composer-input")).toBe("1. 第一项任务\n2. ");

  // Typing second item and inserting another newline continues to `3. `
  await app.type("id:chat-composer-input", "第二项任务\n");
  expect(app.value("id:chat-composer-input")).toBe("1. 第一项任务\n2. 第二项任务\n3. ");

  // Pressing newline on empty numbered line `3. ` clears the prefix cleanly to exit list
  await app.type("id:chat-composer-input", "\n");
  expect(app.value("id:chat-composer-input")).toBe("1. 第一项任务\n2. 第二项任务\n\n");
});

test("Item 6 — Settings Workspace uses card sections without numeric headings, SegmentedControl, and compact accent swatch row", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  expect(app.layout("id:settings-ws-card-appearance")).not.toBeNull();
  expect(app.layout("id:settings-ws-card-layout")).not.toBeNull();
  expect(app.layout("id:settings-ws-card-interaction")).not.toBeNull();
  expect(app.layout("id:settings-ws-card-session")).not.toBeNull();
  expect(app.layout("id:settings-ws-card-guardrails")).not.toBeNull();
  expect(app.layout("id:settings-corner-radius-stepper")).not.toBeNull();
  expect(app.layout("id:settings-seg-theme-mode")).not.toBeNull();
  expect(app.layout("id:settings-seg-busy-send")).not.toBeNull();
  expect(app.layout("id:settings-seg-file-click")).not.toBeNull();
  expect(app.layout("id:settings-surface-grid")).not.toBeNull();
  expect(app.layout("id:settings-themes-open-dir-btn")).not.toBeNull();
  expect(app.layout("id:settings-themes-reload-btn")).not.toBeNull();
  expect(app.layout("id:settings-accent-swatch-row")).not.toBeNull();

  const joined = app.texts().join("\n");
  expect(joined).toContain("主题与配色");
  expect(joined).toContain("布局、字号与动效");
  expect(joined).toContain("交互与窗口");
  expect(joined).toContain("会话行为");
  expect(joined).toContain("护栏与工作区");
  expect(joined).not.toContain("01 /");
  expect(joined).not.toContain("05 /");
  expect(joined).not.toContain("10 /");
});

test("Item 8 — Composer unsent drafts persist per conversation across switches & app restarts, and clear immediately after send", async () => {
  // Pure key resolution (two-layer architecture: "global" -> "anna", "agent" -> "subagent:<id>", legacy "project" safely falls back to "anna")
  expect(resolveComposerDraftKey({ talkLevel: "global" })).toBe("anna");
  expect(resolveComposerDraftKey({ talkLevel: "project", projectId: "p1" })).toBe("anna");
  expect(resolveComposerDraftKey({ talkLevel: "agent", agentId: "w-1" })).toBe("subagent:w-1");

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. Type unsent draft in global ANNA console
  await app.type("id:chat-composer-input", "ANNA 未发送草稿");
  expect(app.value("id:chat-composer-input")).toBe("ANNA 未发送草稿");

  // 2. Switch to Sub-Agent r-1 -> ANNA draft flushes immediately, r-1 starts empty
  await app.press("id:subagent-r-1");
  expect(app.value("id:chat-composer-input")).toBe("");
  await app.type("id:chat-composer-input", "审查员专属草稿");

  // 3. Switch to Sub-Agent w-1 -> r-1 draft flushes, w-1 starts empty
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  expect(app.value("id:chat-composer-input")).toBe("");
  await app.type("id:chat-composer-input", "Worker 临时草稿");

  // 4. Switch back to ANNA -> exact ANNA draft restored; switch to r-1 -> exact r-1 draft restored
  await app.press("id:bot-global-anna");
  expect(app.value("id:chat-composer-input")).toBe("ANNA 未发送草稿");
  await app.press("id:subagent-r-1");
  expect(app.value("id:chat-composer-input")).toBe("审查员专属草稿");

  // Wait > 250ms debounce and inspect persisted Storage snapshot
  await app.wait(300);
  const persistedSnapshot = { ...app.storage() };
  const parsed = parsePersistedComposerDrafts(persistedSnapshot[COMPOSER_DRAFTS_STORAGE_KEY]);
  expect(parsed["anna"]?.text).toBe("ANNA 未发送草稿");
  expect(parsed["subagent:r-1"]?.text).toBe("审查员专属草稿");
  expect(parsed["subagent:w-1"]?.text).toBe("Worker 临时草稿");

  // 5. Sending r-1's draft clears ONLY `subagent:r-1` from Storage immediately
  await app.submit("id:chat-composer-input");
  expect(app.value("id:chat-composer-input")).toBe("");
  await app.wait(50);
  const afterSend = parsePersistedComposerDrafts(app.storage()[COMPOSER_DRAFTS_STORAGE_KEY]);
  expect(afterSend["subagent:r-1"]).toBeUndefined();
  expect(afterSend["anna"]?.text).toBe("ANNA 未发送草稿");
  expect(afterSend["subagent:w-1"]?.text).toBe("Worker 临时草稿");

  // 6. Simulated app restart with saved Storage restores ANNA's & Worker's unsent drafts automatically
  const restarted = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    storage: { ...app.storage() },
    ...RPC_HOST,
  });
  await restarted.wait(60);
  expect(restarted.value("id:chat-composer-input")).toBe("ANNA 未发送草稿");
  await restarted.press("id:subagent-r-1");
  expect(restarted.value("id:chat-composer-input")).toBe("");
  await restarted.press("id:sidebar-project-standby-toggle-proj-app-core");
  await restarted.press("id:subagent-w-1");
  expect(restarted.value("id:chat-composer-input")).toBe("Worker 临时草稿");
});

test("Preloaded non-empty draft sync hydration on ChatView mount restores text & quote without TDZ error", async () => {
  const preloadedStorage = {
    [COMPOSER_DRAFTS_STORAGE_KEY]: JSON.stringify({
      anna: {
        text: "热更同步草稿恢复回归测试",
        quotes: [{ id: "q-tdz-1", text: "被引用上下文片段", sender: "ANNA" }],
        attachmentPaths: [],
      },
    }),
  };
  const app = await open("./preloadedDraftRestore.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    storage: preloadedStorage,
    ...RPC_HOST,
  });
  await app.waitFor("id:chat-composer-input", { timeout: 5000 });
  expect(app.value("id:chat-composer-input")).toBe("热更同步草稿恢复回归测试");
  expect(app.texts().join("\n")).toContain("被引用上下文片段");
});

test("Cross-session & inter-agent messages: classifier, deduplication with SubAgentTaskBriefCard, and MarkdownMessage rendering inside Collapsible bubbles", async () => {
  // 1. Pure classifier & Markdown stripping checks
  expect(
    stripMarkdownSyntaxForPreview("## 任务目标\n1. **折叠项目组**：接入 `Collapsible`\n- [x] 删除多余行"),
  ).toBe("任务目标 折叠项目组：接入 Collapsible 删除多余行");

  const initInfo = classifyCrossSessionMessage({
    kind: "captain",
    sender: "PROJECT ANNA · 主控",
    subtag: "初次派单",
    text: "**4 项精准 UI 修复**\n\n## 1. 简报折叠\n- 支持点击项目行折叠",
  });
  expect(initInfo?.kind).toBe("initial_dispatch");
  expect(initInfo?.badge).toBe("初次派单");
  expect(initInfo?.title).toBe("4 项精准 UI 修复");
  expect(initInfo?.preview).toContain("简报折叠");
  expect(initInfo?.preview).toContain("支持点击项目行折叠");
  expect(initInfo?.preview).not.toContain("##");
  expect(initInfo?.preview).not.toContain("**");

  const followInfo = classifyCrossSessionMessage({
    kind: "captain",
    sender: "PROJECT ANNA · 主控",
    subtag: "续派指令",
    text: "## 返工说明\n请检查 **BriefingBoard.tsx** 测试",
  });
  expect(followInfo?.kind).toBe("followup_dispatch");
  expect(followInfo?.title).toBe("返工说明");
  expect(followInfo?.preview).toBe("请检查 BriefingBoard.tsx 测试");

  const autoWakeInfo = classifyCrossSessionMessage({
    kind: "system",
    sender: "SYSTEM",
    subtag: "auto-wake",
    routedFrom: "subagent_autowake",
    text: "[ANNA SubAgent Auto-Wake] 子代理 FE-WORKER（前端）已提交交接 (anna_submit_handoff)\n- 状态：review | Diff：+80 / -12",
  });
  expect(autoWakeInfo?.kind).toBe("subagent_autowake");
  expect(autoWakeInfo?.badge).toBe("子代理交接");
  expect(autoWakeInfo?.title).toBe("子代理 FE-WORKER（前端）已提交交接 (anna_submit_handoff)");
  expect(autoWakeInfo?.title).not.toContain("[ANNA SubAgent Auto-Wake]");

  const crossProjInfo = classifyCrossSessionMessage({
    kind: "anna",
    sender: "ANNA · 全局主控",
    subtag: "跨项目穿透派单",
    text: "[来自顶层 ANNA 全局主控的跨项目指令]\n## 图标高清修复\n请补全 20/30/36/40 DPI 帧",
  });
  expect(crossProjInfo?.kind).toBe("cross_project_dispatch");
  expect(crossProjInfo?.badge).toBe("跨项目穿透派单");
  expect(crossProjInfo?.title).toBe("图标高清修复");

  // Regular human & assistant replies are NOT collapsed as cross-session bubbles
  expect(
    classifyCrossSessionMessage({
      kind: "human",
      sender: "VILLA",
      subtag: "",
      text: "请帮我修复图标模糊",
    }),
  ).toBeNull();
  expect(
    classifyCrossSessionMessage({
      kind: "captain",
      sender: "App-Core",
      subtag: "claude-opus-4.6 · High",
      text: "好的，已安排子代理处理。",
    }),
  ).toBeNull();

  expect(
    hasInitialDispatchMessageInList([
      { kind: "captain", sender: "App-Core", subtag: "初次派单", text: "spec" },
    ]),
  ).toBe(true);

  // 2. Live UI verification: deduplication + default-collapsed + MarkdownMessage inside Collapsible
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Spawn a sub-agent with rich Markdown spec AND emit its persisted `初次派单` message
  await app.host.send("anna.event", {
    seqId: 9801,
    transient: false,
    ts: Date.now(),
    type: "subagent.spawned",
    projectId: "proj-app-core",
    subAgentId: "sa-md-dedupe",
    payload: {
      subAgent: {
        id: "sa-md-dedupe",
        projectId: "proj-app-core",
        code: "FE-WORKER",
        role: "WORKER",
        roleLabel: "前端精修",
        handle: "fe-worker-dedupe",
        taskTitle: "跨 Session 气泡去重与 Markdown 渲染",
        taskSpecMd: "## 任务目标\n- **单气泡收口**：只渲染一遍\n```ts\nconst ok = true;\n```",
        branch: "wt/fe-worker-dedupe",
        portOffset: 120,
        cliDriver: "claude",
        modelId: "claude-opus-4.6",
        thinking: "high",
        status: "running",
        allowedPaths: ["apps/desktop/src/components/"],
        updatedAt: Date.now(),
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 9802,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    projectId: "proj-app-core",
    subAgentId: "sa-md-dedupe",
    payload: {
      message: {
        id: "msg-init-dedupe-1",
        channel: "sub_agent",
        projectId: "proj-app-core",
        subAgentId: "sa-md-dedupe",
        senderKind: "captain",
        senderName: "App-Core · 主控",
        subtag: "初次派单",
        contentMd:
          "**跨 Session 气泡去重与 Markdown 渲染**\n\n## 任务目标\n- **单气泡收口**：只渲染一遍\n```ts\nconst ok = true;\n```",
        createdAt: Date.now(),
        meta: null,
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 9803,
    transient: false,
    ts: Date.now() + 10,
    type: "chat.message",
    projectId: "proj-app-core",
    subAgentId: "sa-md-dedupe",
    payload: {
      message: {
        id: "msg-followup-1",
        channel: "sub_agent",
        projectId: "proj-app-core",
        subAgentId: "sa-md-dedupe",
        senderKind: "captain",
        senderName: "App-Core · 主控",
        subtag: "续派指令",
        contentMd: "## 追加要求\n- 保留 **TYPE_SCALE** 最小 11px",
        createdAt: Date.now() + 10,
        meta: null,
      },
    },
  });

  await app.press("id:subagent-sa-md-dedupe");

  // Duplicate top SubAgentTaskBriefCard is suppressed when `初次派单` message exists!
  expect(app.layout("id:subagent-task-brief-card")).toBeNull();
  expect(app.layout("id:cross-session-bubble-msg-init-dedupe-1")).not.toBeNull();
  expect(app.layout("id:cross-session-bubble-msg-followup-1")).not.toBeNull();

  // Collapsed by default: zero raw `##` or `**` exposed, body is hidden
  expect(app.accessibility("id:cross-session-toggle-msg-init-dedupe-1")?.expanded).toBe(false);
  expect(app.layout("id:cross-session-body-msg-init-dedupe-1")).toBeNull();
  const collapsedTexts = app.texts().join("\n");
  expect(collapsedTexts).toContain("跨 Session 气泡去重与 Markdown 渲染");
  expect(collapsedTexts).toContain("初次派单");
  expect(collapsedTexts).toContain("续派指令");
  expect(collapsedTexts).not.toContain("## 任务目标");
  expect(collapsedTexts).not.toContain("**单气泡收口**");

  // Expand `初次派单` bubble -> full MarkdownMessage renders headings, bold, and code block!
  await app.press("id:cross-session-toggle-msg-init-dedupe-1");
  expect(app.accessibility("id:cross-session-toggle-msg-init-dedupe-1")?.expanded).toBe(true);
  expect(app.layout("id:cross-session-body-msg-init-dedupe-1")).not.toBeNull();
  expect(app.layout("id:chat-msg-md-msg-init-dedupe-1")).not.toBeNull();
  expect(app.layout("id:md-code-block")).not.toBeNull();
  const expandedTexts = app.texts().join("\n");
  expect(expandedTexts).toContain("任务目标");
  expect(expandedTexts).toContain("单气泡收口");
  expect(expandedTexts).not.toContain("## 任务目标");
  expect(expandedTexts).not.toContain("**单气泡收口**");

  // Collapse back cleanly
  await app.press("id:cross-session-toggle-msg-init-dedupe-1");
  expect(app.accessibility("id:cross-session-toggle-msg-init-dedupe-1")?.expanded).toBe(false);
  expect(app.layout("id:cross-session-body-msg-init-dedupe-1")).toBeNull();

  // 3. ANNA global chat: `[ANNA SubAgent Auto-Wake]` & `跨项目穿透派单` also unify into collapsible Markdown bubbles
  await app.host.send("anna.event", {
    seqId: 9804,
    transient: false,
    ts: Date.now() + 20,
    type: "chat.message",
    payload: {
      message: {
        id: "msg-autowake-1",
        channel: "anna",
        projectId: null,
        senderKind: "system",
        senderName: "SYSTEM",
        subtag: "auto-wake",
        contentMd:
          "[ANNA SubAgent Auto-Wake] 子代理 FE-WORKER（前端）已提交交接 (anna_submit_handoff)\n- **验证**：`nsh test` 全量通过",
        createdAt: Date.now() + 20,
        meta: { routedFrom: "subagent_autowake" },
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 9805,
    transient: false,
    ts: Date.now() + 30,
    type: "chat.message",
    payload: {
      message: {
        id: "msg-cross-proj-1",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA · 全局主控",
        subtag: "跨项目穿透派单",
        contentMd: "## 跨项目任务\n请同步升级 **anna-icon.ico** DPI 帧",
        createdAt: Date.now() + 30,
        meta: null,
      },
    },
  });

  await app.press("id:sidebar-card-anna");
  expect(app.layout("id:cross-session-bubble-msg-autowake-1")).not.toBeNull();
  expect(app.layout("id:cross-session-bubble-msg-cross-proj-1")).not.toBeNull();
  expect(app.accessibility("id:cross-session-toggle-msg-autowake-1")?.expanded).toBe(false);
  expect(app.accessibility("id:cross-session-toggle-msg-cross-proj-1")?.expanded).toBe(false);
  await app.press("id:cross-session-toggle-msg-autowake-1");
  expect(app.layout("id:chat-msg-md-msg-autowake-1")).not.toBeNull();
  await app.press("id:cross-session-toggle-msg-cross-proj-1");
  expect(app.layout("id:chat-msg-md-msg-cross-proj-1")).not.toBeNull();
});

test("Dispatch cards remove decorative leading dots and squares: CrossSessionMessageBubble & SubAgentTaskBriefCard align flush left", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // 1. SubAgent with standalone SubAgentTaskBriefCard (no persisted `初次派单` message)
  await app.host.send("anna.event", {
    seqId: 9901,
    transient: false,
    ts: Date.now(),
    type: "subagent.spawned",
    projectId: "proj-app-core",
    payload: {
      subAgent: {
        id: "sa-nodot-brief",
        projectId: "proj-app-core",
        code: "NODOT-BRIEF",
        taskTitle: "去装饰点派单卡验证",
        taskSpecMd: "## 目标\n确认标题行直接从「子代理派单任务」左对齐开始，无前导方块。",
        branch: "wt/nodot-brief",
        cliDriver: "claude",
        status: "running",
      },
    },
  });
  await app.press("id:subagent-sa-nodot-brief");
  await app.wait(300);

  const briefToggle = app.layout("id:subagent-brief-toggle")!;
  const briefLabel = app.layout("id:subagent-brief-header-label")!;
  expect(briefToggle).not.toBeNull();
  expect(briefLabel).not.toBeNull();
  // paddingHorizontal is 12; previously a 6px square + 6px gap pushed the label to +24px
  expect(briefLabel.x - briefToggle.x).toBeLessThanOrEqual(14);
  expect(briefLabel.x - briefToggle.x).toBeGreaterThanOrEqual(10);

  // 2. SubAgent with persisted `初次派单` & `续派指令` CrossSessionMessageBubble cards
  await app.host.send("anna.event", {
    seqId: 9902,
    transient: false,
    ts: Date.now() + 10,
    type: "chat.message",
    payload: {
      message: {
        id: "msg-nodot-init",
        channel: "sub_agent",
        projectId: "proj-app-core",
        subAgentId: "sa-nodot-brief",
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "初次派单",
        contentMd: "## 初次派单\n标题行直接从 ANNA Logo 开始，无前导圆点。",
        createdAt: Date.now() + 10,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9903,
    transient: false,
    ts: Date.now() + 20,
    type: "chat.message",
    payload: {
      message: {
        id: "msg-nodot-followup",
        channel: "sub_agent",
        projectId: "proj-app-core",
        subAgentId: "sa-nodot-brief",
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "续派指令",
        contentMd: "请顺带清理续派指令卡片前导圆点。",
        createdAt: Date.now() + 20,
      },
    },
  });
  await app.wait(60);

  for (const msgId of ["msg-nodot-init", "msg-nodot-followup"]) {
    const toggleBox = app.layout(`id:cross-session-toggle-${msgId}`)!;
    const senderBox = app.layout(`id:chat-msg-sender-${msgId}`)!;
    expect(toggleBox).not.toBeNull();
    expect(senderBox).not.toBeNull();
    // paddingHorizontal is 12; previously a 6px dot + 6px gap pushed the ANNA logo to +24px
    expect(senderBox.x - toggleBox.x).toBeLessThanOrEqual(14);
    expect(senderBox.x - toggleBox.x).toBeGreaterThanOrEqual(10);
  }
});
