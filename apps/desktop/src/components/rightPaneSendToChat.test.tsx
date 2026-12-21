import { expect, open, test } from "nsh/test";
import {
  formatDocumentQuoteForChat,
  resolveDocumentTargetAgent,
} from "../client/documentTarget";
import type { ChatMessage, Project, SubAgent } from "../client/types";

const RPC_HOST = {
  host: {
    params: {},
    handlers: {
      "anna.rpc": null,
    },
  },
} as const;

function makeAgent(overrides: Partial<SubAgent> & { id: string; code: string }): SubAgent {
  return {
    id: overrides.id,
    handle: overrides.handle ?? overrides.code.toLowerCase(),
    code: overrides.code,
    taskTitle: overrides.taskTitle ?? `${overrides.code} task`,
    branch: overrides.branch ?? "wt/test",
    worktreePath: overrides.worktreePath,
    port: "+100",
    cliId: "claude",
    cli: "Claude",
    modelId: "claude-sonnet-4-6",
    thinking: "medium",
    context: "200k",
    fast: false,
    status: overrides.status ?? "waiting",
    takeover: false,
    merged: false,
    discarded: overrides.discarded ?? false,
    archived: overrides.archived ?? false,
    bypassOrchestrator: overrides.bypassOrchestrator ?? false,
    forkGeneration: 0,
    retryCount: 0,
    waitingOn: [],
    allowedPaths: [],
    stats: { add: 0, del: 0 },
    logs: [],
    ptyInit: "",
    directMessages: overrides.directMessages ?? [],
    files: overrides.files ?? [],
    updatedAt: overrides.updatedAt ?? 1000,
  };
}

function makeProject(overrides: Partial<Project> & { id: string; name: string; path: string }): Project {
  return {
    id: overrides.id,
    handle: overrides.handle ?? overrides.id,
    name: overrides.name,
    path: overrides.path,
    botKind: "dev",
    groupId: "g1",
    systemPrompt: "",
    enableWorktree: true,
    enableHeartbeat: false,
    enableMemoryDocs: true,
    avatarId: "bot-01",
    accentIndex: 0,
    captainCliId: "claude",
    captainCli: "Claude",
    captainModelId: "claude-sonnet-4-6",
    captainThinking: "medium",
    captainContext: "200k",
    captainFast: false,
    costSpent: 0,
    costBudget: 10,
    selectedAgentId: overrides.selectedAgentId ?? overrides.agents?.[0]?.id ?? "",
    selectedFileIdx: 0,
    memory: { version: 1, contextSize: "0 KB", preferences: [], verifiedFacts: [], decisions: [] },
    arenas: [],
    agents: overrides.agents ?? [],
    messages: overrides.messages ?? [],
  };
}

test("resolveDocumentTargetAgent follows multi-level priority (explicit -> worktree -> files -> messages -> project active -> fallback)", () => {
  const writer = makeAgent({
    id: "ag-writer",
    code: "写作助手",
    worktreePath: "E:\\Repo\\.worktrees\\wt-writer",
    files: [
      {
        path: "docs/ARTICLE.md",
        flag: "M",
        language: "markdown",
        add: 10,
        del: 0,
        patch: "",
        comments: [],
      },
    ],
    directMessages: [
      {
        id: "m-w1",
        kind: "worker",
        sender: "写作助手",
        subtag: "",
        time: "10:00",
        text: "已生成大纲：E:\\Repo\\notes\\OUTLINE.md",
        createdAt: 2000,
      },
    ],
    updatedAt: 2000,
  });

  const coder = makeAgent({
    id: "ag-coder",
    code: "FE-WORKER",
    worktreePath: "E:\\Repo\\.worktrees\\wt-fe",
    updatedAt: 3000,
  });

  const soloDirect = makeAgent({
    id: "ag-daily",
    code: "研究助手",
    bypassOrchestrator: true,
    updatedAt: 4000,
  });

  const projMain = makeProject({
    id: "proj-1",
    name: "ANNA",
    path: "E:\\Repo",
    agents: [writer, coder],
  });

  const projSolo = makeProject({
    id: "proj-2",
    name: "Research",
    path: "E:\\Research",
    agents: [soloDirect],
  });

  const globalMessages: ChatMessage[] = [
    {
      id: "gm-1",
      kind: "anna",
      sender: "ANNA",
      subtag: "",
      time: "10:05",
      text: "交付文档：E:\\Repo\\docs\\HANDOFF.md",
      handoffCard: {
        cardKind: "handoff_delivery",
        subAgentId: "ag-coder",
        projectId: "proj-1",
        projectName: "ANNA",
        code: "FE-WORKER",
        taskTitle: "Frontend",
      },
      createdAt: 5000,
    },
  ];

  const baseCtx = {
    projects: [projMain, projSolo],
    activeProjectId: "proj-1",
    talkLevel: "global" as const,
    activeAgentId: "",
    globalMessages,
  };

  // 1. Explicit sourceAgentId wins even if path is outside worktree
  const explicit = resolveDocumentTargetAgent(
    {
      path: "E:\\Outside\\SPEC.md",
      sourceProjectId: "proj-1",
      sourceAgentId: "ag-writer",
    },
    baseCtx,
  );
  expect(explicit.talkLevel).toBe("agent");
  expect(explicit.agentId).toBe("ag-writer");
  expect(explicit.label).toBe("写作助手");
  expect(explicit.reason).toBe("explicit");

  // 2. Worktree path longest-prefix match (case/slash insensitive on Windows)
  const byWt = resolveDocumentTargetAgent(
    { path: "e:/repo/.worktrees/wt-fe/docs/README.md" },
    baseCtx,
  );
  expect(byWt.agentId).toBe("ag-coder");
  expect(byWt.label).toBe("FE-WORKER");
  expect(byWt.reason).toBe("worktree");

  // 3. Agent changed files match
  const byFiles = resolveDocumentTargetAgent(
    { path: "E:\\Repo\\docs\\ARTICLE.md" },
    baseCtx,
  );
  expect(byFiles.agentId).toBe("ag-writer");
  expect(byFiles.reason).toBe("agent_files");

  // 4a. Agent directMessages mention match
  const byDirectMsg = resolveDocumentTargetAgent(
    { path: "E:\\Repo\\notes\\OUTLINE.md" },
    baseCtx,
  );
  expect(byDirectMsg.agentId).toBe("ag-writer");
  expect(byDirectMsg.reason).toBe("agent_message");

  // 4b. Global handoff message mention match
  const byGlobalHandoff = resolveDocumentTargetAgent(
    { path: "E:\\Repo\\docs\\HANDOFF.md" },
    baseCtx,
  );
  expect(byGlobalHandoff.agentId).toBe("ag-coder");
  expect(byGlobalHandoff.reason).toBe("agent_message");

  // 5. Owning project active/direct agent fallback
  const byProject = resolveDocumentTargetAgent(
    { path: "E:\\Research\\paper.md" },
    baseCtx,
  );
  expect(byProject.projectId).toBe("proj-2");
  expect(byProject.agentId).toBe("ag-daily");
  expect(byProject.label).toBe("研究助手");
  expect(byProject.reason).toBe("project_active_agent");

  // 6. Unrelated path falls back gracefully to current active session (global ANNA or current agent)
  const fallbackGlobal = resolveDocumentTargetAgent(
    { path: "D:\\Misc\\random.md" },
    baseCtx,
  );
  expect(fallbackGlobal.talkLevel).toBe("global");
  expect(fallbackGlobal.label).toBe("ANNA");
  expect(fallbackGlobal.reason).toBe("fallback_current");

  const fallbackCurrentAgent = resolveDocumentTargetAgent(
    { path: "D:\\Misc\\random.md" },
    { ...baseCtx, talkLevel: "agent", activeAgentId: "ag-coder" },
  );
  expect(fallbackCurrentAgent.talkLevel).toBe("agent");
  expect(fallbackCurrentAgent.agentId).toBe("ag-coder");
  expect(fallbackCurrentAgent.reason).toBe("fallback_current");
});

test("formatDocumentQuoteForChat formats selection with source metadata and path-only fallback without selection", () => {
  const withSelection = formatDocumentQuoteForChat({
    path: "E:\\Repo\\docs\\SPEC.md",
    name: "SPEC.md",
    line: 12,
    endLine: 20,
    selectedText: "  关键段落需要润色。\n第二行说明。  ",
  });
  expect(withSelection).toBe(
    "`SPEC.md#L12-L20` (`E:\\Repo\\docs\\SPEC.md`)\n关键段落需要润色。\n第二行说明。",
  );

  const withoutSelection = formatDocumentQuoteForChat({
    path: "E:\\Repo\\docs\\SPEC.md",
    name: "SPEC.md",
  });
  expect(withoutSelection).toBe("`SPEC.md` (`E:\\Repo\\docs\\SPEC.md`)");
});

test("RightPane MD & Code preview context menu uses ContextMenuHost, jumps to generating Agent while preserving preview, and populates composer quote", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Ensure demo project & a dedicated sub-agent with worktreePath exist via daemon snapshot/event
  await app.host.send("anna.event", {
    seqId: 99101,
    type: "subagent.updated",
    projectId: "proj-app-core",
    subAgentId: "sa-writer-ctx",
    payload: {
      subAgent: {
        id: "sa-writer-ctx",
        projectId: "proj-app-core",
        code: "WRITER-BOT",
        taskTitle: "撰写产品方案",
        status: "waiting",
        branch: "wt/writer-ctx",
        worktreePath: "C:\\workspace\\project\\.worktrees\\wt-writer-ctx",
        isolationMode: "worktree",
      },
    },
  });

  // In ANNA global session, emit a message referencing a Markdown doc inside WRITER-BOT's worktree
  await app.host.send("anna.event", {
    seqId: 99102,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-right-ctx-md-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd:
          "方案初稿：[PROPOSAL.md](file:///C:/workspace/project/.worktrees/wt-writer-ctx/docs/PROPOSAL.md)\n\n代码：[index.ts](file:///C:/workspace/project/.worktrees/wt-writer-ctx/src/index.ts#L5-L12)",
        createdAt: Date.now(),
      },
    },
  });

  // 1. Open the Markdown file in RightPane while left side is on global ANNA chat
  await app.press("id:md-file-link-PROPOSAL.md");
  expect(app.layout("id:right-md-pane")).not.toBeNull();
  expect(app.layout("id:native-md-viewer")).not.toBeNull();

  // 2. Right-click rendered Markdown -> ANNA self-drawn ContextMenu opens (no native menu), shows Copy Path & Send to Chat (WRITER-BOT)
  await app.rightClick("id:native-md-viewer");
  expect(app.menu()).toBeNull();
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  expect(app.layout("id:ctx-right-copy")).not.toBeNull();
  expect(app.layout("id:ctx-right-send-to-chat")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("WRITER-BOT");

  // 3. Copy action without selection copies document path
  await app.press("id:ctx-right-copy");
  expect(app.layout("id:anna-context-menu")).toBeNull();
  expect(app.clipboard()).toBe(
    "C:\\workspace\\project\\.worktrees\\wt-writer-ctx\\docs\\PROPOSAL.md",
  );

  // 4. Right-click -> Send to Chat: automatically switches left session to WRITER-BOT, keeps RightPane MD open, and populates composer quote bar without auto-sending
  await app.rightClick("id:native-md-viewer");
  await app.press("id:ctx-right-send-to-chat");
  expect(app.layout("id:anna-context-menu")).toBeNull();
  expect(app.layout("id:right-md-pane")).not.toBeNull();
  expect(app.layout("id:composer-quotes-bar")).not.toBeNull();
  const textsAfterJump = app.texts().join("\n");
  expect(textsAfterJump).toContain("PROPOSAL.md");
  expect(textsAfterJump).toContain("WRITER-BOT");

  // 5. Switch MD viewer to raw source Editor and verify right-click opens custom ContextMenu
  await app.press("id:right-md-toggle-source-btn");
  expect(app.layout("id:native-md-source-viewer")).not.toBeNull();
  await app.rightClick("id:native-md-source-viewer");
  expect(app.menu()).toBeNull();
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  expect(app.layout("id:ctx-right-copy")).not.toBeNull();
  expect(app.layout("id:ctx-right-send-to-chat")).not.toBeNull();
  await app.keyboard.press("escape");
  expect(app.layout("id:anna-context-menu")).toBeNull();

  // 6. Open CODE preview after returning to ANNA global, then verify right-click -> Send to Chat jumps back to WRITER-BOT and preserves right-code-pane
  await app.press("id:sidebar-card-anna");
  await app.press("id:md-file-link-index.ts");
  expect(app.layout("id:right-code-pane")).not.toBeNull();
  expect(app.layout("id:native-readonly-code-viewer")).not.toBeNull();

  await app.rightClick("id:native-readonly-code-viewer");
  expect(app.menu()).toBeNull();
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  expect(app.layout("id:ctx-right-copy")).not.toBeNull();
  expect(app.layout("id:ctx-right-send-to-chat")).not.toBeNull();
  await app.press("id:ctx-right-send-to-chat");
  expect(app.layout("id:anna-context-menu")).toBeNull();
  expect(app.layout("id:right-code-pane")).not.toBeNull();
  expect(app.layout("id:composer-quotes-bar")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("index.ts#L5-L12");
});
