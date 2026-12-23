import { expect, open, test } from "nsh/test";
import { signal } from "nsh";
import {
  createSideThreadController,
  formatSideAttachmentsForPrompt,
  mergeSideQuotesText,
  parseSlashSideCommand,
  type SideThreadDTO,
} from "../client/sideThreadStore";
import { t } from "../i18n";
import {
  hasActiveSideChatContent,
  resolveSideCollapseA11yKey,
  resolveSidePillSummary,
} from "./SideChatPane";

const TELEMETRY_HOST = {
  host: {
    params: {},
    handlers: {
      "anna.rpc": null,
    },
  },
} as const;

async function waitFor(predicate: () => boolean, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
}

function getRpcs(
  app: Awaited<ReturnType<typeof open>>,
  method?: string,
): Array<{ method: string; params: Record<string, unknown> }> {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> })
    .filter((d) => !method || d.method === method);
}

test("parseSlashSideCommand, attachment/quote prompt builders & resolveSidePillSummary handle edge cases and bilingual states", () => {
  expect(parseSlashSideCommand("/side")).toEqual({ matched: true, query: "" });
  expect(parseSlashSideCommand("  /side   ")).toEqual({ matched: true, query: "" });
  expect(parseSlashSideCommand("/side 解释一下 Raft")).toEqual({
    matched: true,
    query: "解释一下 Raft",
  });
  expect(parseSlashSideCommand("/SIDE\nmulti line")).toEqual({
    matched: true,
    query: "multi line",
  });
  expect(parseSlashSideCommand("/sidekick test")).toEqual({ matched: false });
  expect(parseSlashSideCommand("hello /side world")).toEqual({ matched: false });

  expect(
    formatSideAttachmentsForPrompt("看一下这个文档", [
      {
        id: "a1",
        name: "spec.md",
        kind: "markdown",
        mimeType: "text/markdown",
        path: "E:\\Demo\\spec.md",
      },
    ]),
  ).toContain("<attached_files>");
  expect(
    formatSideAttachmentsForPrompt("", [
      {
        id: "a2",
        name: "shot.png",
        kind: "image",
        mimeType: "image/png",
        path: "E:\\Demo\\shot.png",
      },
    ]),
  ).toContain("[image] shot.png (E:\\Demo\\shot.png)");
  expect(
    mergeSideQuotesText("quote A", [{ id: "q1", text: "quote B" }]),
  ).toBe("quote A\n\nquote B");

  const baseThread: SideThreadDTO = {
    id: "side-1",
    parentConversationKey: "anna:global",
    slotIndex: 1,
    title: "旁白 #1",
    status: "idle",
    activeTurnId: null,
    lastError: null,
    cliDriver: "antigravity",
    modelId: null,
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  };

  expect(resolveSidePillSummary([], null, "zh")).toBeNull();
  expect(resolveSidePillSummary([baseThread], baseThread, "zh")).toEqual({
    label: "Side · #1",
    tone: "idle",
    count: 1,
  });

  const streaming: SideThreadDTO = { ...baseThread, status: "streaming", activeTurnId: "t1" };
  expect(resolveSidePillSummary([streaming], streaming, "zh")?.label).toBe("Side · 生成中");
  expect(resolveSidePillSummary([streaming], streaming, "en")?.label).toBe("Side · Streaming");

  const replied: SideThreadDTO = {
    ...baseThread,
    messages: [{ id: "m1", role: "assistant", text: "Done", createdAt: 2 }],
  };
  expect(resolveSidePillSummary([replied], replied, "zh")?.label).toBe("Side · 已回复");
  expect(resolveSidePillSummary([replied], replied, "en")?.label).toBe("Side · Replied");

  const errored: SideThreadDTO = { ...baseThread, status: "error", lastError: "boom" };
  expect(resolveSidePillSummary([errored], errored, "zh")?.label).toBe("Side · 出错");
  expect(resolveSidePillSummary([errored], errored, "en")?.label).toBe("Side · Error");

  // Empty 0-message idle thread uses plain collapse copy; active threads use "keep chat" copy
  expect(hasActiveSideChatContent([])).toBe(false);
  expect(hasActiveSideChatContent([baseThread])).toBe(false);
  expect(resolveSideCollapseA11yKey([baseThread])).toBe("sideThread.collapseEmptyA11y");
  expect(hasActiveSideChatContent([streaming])).toBe(true);
  expect(resolveSideCollapseA11yKey([streaming])).toBe("sideThread.minimizeA11y");
  expect(hasActiveSideChatContent([replied])).toBe(true);
  expect(resolveSideCollapseA11yKey([replied])).toBe("sideThread.minimizeA11y");
  expect(hasActiveSideChatContent([errored])).toBe(true);
  expect(resolveSideCollapseA11yKey([errored])).toBe("sideThread.minimizeA11y");
});

test("createSideThreadController handles 5 RPCs, cross-page focus/drafts, closeAll burn & parentConversationKey isolation", async () => {
  const parentKey = signal<string | null>("anna:global");
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const sampleThread = (overrides: Partial<SideThreadDTO> = {}): SideThreadDTO => ({
    id: "side-1",
    parentConversationKey: "anna:global",
    slotIndex: 1,
    title: "旁白 #1",
    status: "idle",
    activeTurnId: null,
    lastError: null,
    cliDriver: "antigravity",
    modelId: "gemini-4-neon",
    messages: [],
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  });

  const ctrl = createSideThreadController({
    callRpc: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      calls.push({ method, params: params ?? {} });
      if (method === "sideThread.list") {
        return { threads: [sampleThread({ id: "side-1", parentConversationKey: "anna:global" })] } as T;
      }
      if (method === "sideThread.create") {
        return {
          thread: sampleThread({
            id: "side-2",
            slotIndex: 2,
            parentConversationKey: String(params?.parentConversationKey ?? "anna:global"),
            createdAt: 200,
          }),
        } as T;
      }
      if (method === "sideThread.send") {
        const th = sampleThread({
          id: String(params?.threadId),
          status: "streaming",
          activeTurnId: "turn-1",
          messages: [
            { id: "u1", role: "user", text: String(params?.text ?? ""), createdAt: 101 },
          ],
        });
        return { thread: th, message: th.messages[0], turnId: "turn-1" } as T;
      }
      if (method === "sideThread.cancel") {
        return {
          cancelled: true,
          thread: sampleThread({ id: String(params?.threadId), status: "idle" }),
        } as T;
      }
      if (method === "sideThread.close") {
        return { closed: true, threadId: String(params?.threadId), parentConversationKey: "anna:global" } as T;
      }
      return {} as T;
    },
    isDemoMode: () => false,
    activeParentKey: () => parentKey(),
    defaultCliDriver: () => "antigravity",
    defaultModelId: () => "gemini-4-neon",
  });

  // 1. list
  const listed = await ctrl.listSideThreads();
  expect(listed.length).toBe(1);
  expect(ctrl.activeSideThreads().length).toBe(1);
  expect(ctrl.allSideThreads().length).toBe(1);

  // 2. create
  const created = await ctrl.createSideThread();
  expect(created?.id).toBe("side-2");
  expect(ctrl.activeSideThreads().map((th) => th.slotIndex)).toEqual([1, 2]);
  expect(ctrl.activeSideThreadId()).toBe("side-2");
  expect(ctrl.focusedSideThreadId()).toBe("side-2");

  // 3. send + transient delta + updated settle
  await ctrl.sendSideThreadMessage({ threadId: "side-2", text: "hi", includeParentContext: true });
  expect(ctrl.ingestServerEvent("sideThread.delta", {
    threadId: "side-2",
    parentConversationKey: "anna:global",
    turnId: "turn-1",
    messageId: "a1",
    textDelta: "Hello ",
  })).toBe(true);
  expect(ctrl.ingestServerEvent("sideThread.delta", {
    threadId: "side-2",
    parentConversationKey: "anna:global",
    turnId: "turn-1",
    messageId: "a1",
    textDelta: "world",
  })).toBe(true);
  expect(ctrl.activeSideThreadStream()?.text).toBe("Hello world");
  expect(ctrl.focusedSideThreadStream()?.text).toBe("Hello world");

  ctrl.ingestServerEvent("sideThread.updated", {
    thread: sampleThread({
      id: "side-2",
      slotIndex: 2,
      status: "idle",
      activeTurnId: null,
      messages: [
        { id: "u1", role: "user", text: "hi", createdAt: 101 },
        { id: "a1", role: "assistant", text: "Hello world", createdAt: 102 },
      ],
    }),
  });
  expect(ctrl.activeSideThreadStream()).toBeNull();
  expect(ctrl.activeSideThread()?.messages.length).toBe(2);

  // 4. cancel & cross-page focus preservation when switching parentConversationKey
  await ctrl.cancelSideThread("side-2");
  ctrl.stageSideThreadPayload("side-2", { text: "unfinished draft" });
  expect(ctrl.getSideThreadDraft("side-2").text).toBe("unfinished draft");

  parentKey.set("subagent:ag-1");
  expect(ctrl.activeSideThreads().length).toBe(0);
  // Cross-page selectors keep live side threads & focus accessible across conversations!
  expect(ctrl.allSideThreads().length).toBe(2);
  expect(ctrl.focusedSideThreadId()).toBe("side-2");

  parentKey.set("anna:global");
  expect(ctrl.activeSideThreads().length).toBe(2);

  // 5. close single wipes its draft + closeAll burns all remaining
  await ctrl.closeSideThread("side-2");
  expect(ctrl.getSideThreadDraft("side-2").text).toBe("");
  expect(ctrl.activeSideThreads().map((th) => th.id)).toEqual(["side-1"]);

  const burned = await ctrl.closeAllSideThreads();
  expect(burned).toBe(1);
  expect(ctrl.allSideThreads().length).toBe(0);
  expect(ctrl.focusedSideThreadId()).toBeNull();
  expect(calls.map((c) => c.method)).toEqual([
    "sideThread.list",
    "sideThread.create",
    "sideThread.send",
    "sideThread.cancel",
    "sideThread.close",
    "sideThread.close",
  ]);
});

test("C-248 E2E UI: RightPane SideChat migration, full Composer, cross-page collapsed nav pill & burn-on-close destroy", async () => {
  const app = await open("./sideThreadDrawer.fixture.tsx", {
    width: 1280,
    height: 860,
    platform: "windows",
    ...TELEMETRY_HOST,
  });

  await waitFor(() => app.layout("id:rail-sidechat-btn") !== null);
  expect(app.layout("id:composer-side-btn")).toBeNull();
  // Initially closed: RightPane shows Overview, zero SideChat pane or TopBar nav pill mounted
  expect(app.layout("id:side-chat-pane")).toBeNull();
  expect(app.layout("id:topbar-sidechat-nav-pill")).toBeNull();
  expect(app.layout("id:side-drawer-card")).toBeNull();

  // 1. Click sidebar rail SideChat button (below Chat tab) -> creates #1 and opens SideChat INSIDE RightPane
  await app.press("id:rail-sidechat-btn");
  await waitFor(
    () =>
      app.layout("id:side-chat-pane") !== null &&
      app.layout("id:side-pane-tab-side-1") !== null,
  );

  const rightBox = app.layout("id:right-pane")!;
  const sidePaneBox = app.layout("id:side-chat-pane")!;
  const mainComposerBox = app.layout("id:orca-composer-panel")!;
  // SideChat sits strictly inside RightPane to the right of main Composer
  expect(sidePaneBox.x).toBeGreaterThanOrEqual(rightBox.x - 1);
  expect(sidePaneBox.x).toBeGreaterThanOrEqual(mainComposerBox.x + mainComposerBox.width - 2);
  expect(app.layout("id:topbar-sidechat-nav-pill")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("#1");
  expect(app.texts().join("\n")).toContain(t("zh", "sideThread.emptyHint"));

  // C-260: Composer dock has ZERO top divider line, and empty 0-message state shows plain collapse copy
  const dockStyle = app.viewStyle("id:side-composer-dock");
  expect(dockStyle?.borderWidths?.[0] ?? 0).toBe(0);
  expect(app.accessibility("id:side-pane-minimize-btn")?.label).toBe(
    t("zh", "sideThread.collapseEmptyA11y"),
  );

  // 2. Full Composer inside RightPane SideChat: inline context checkbox sits inside action bar (same row as model picker)
  const actionBarBox = app.layout("id:side-composer-action-bar")!;
  const modelBtnBox = app.layout("id:side-composer-model-btn")!;
  const ctxToggleBox = app.layout("id:side-composer-context-toggle")!;
  expect(ctxToggleBox.y).toBeGreaterThanOrEqual(actionBarBox.y - 2);
  expect(ctxToggleBox.y + ctxToggleBox.height).toBeLessThanOrEqual(
    actionBarBox.y + actionBarBox.height + 2,
  );
  expect(ctxToggleBox.x).toBeGreaterThanOrEqual(modelBtnBox.x + modelBtnBox.width - 2);

  await app.press("id:side-composer-context-toggle");
  await app.press("id:fix-stage-side-att");
  await waitFor(() => app.layout("id:side-composer-attachments-bar") !== null);
  expect(app.texts().join("\n")).toContain("design-spec.md");

  await app.type("id:side-composer-input", "帮我对比下两种实现");
  await app.press("id:side-composer-send-btn");
  await waitFor(() => getRpcs(app, "sideThread.send").length === 1);

  const firstSideSend = getRpcs(app, "sideThread.send")[0]!.params;
  expect(firstSideSend.threadId).toBe("side-1");
  expect(String(firstSideSend.text)).toContain("帮我对比下两种实现");
  expect(String(firstSideSend.text)).toContain("design-spec.md");
  expect(firstSideSend.includeParentContext).toBe(true);
  // Main chat queue must remain completely untouched
  expect(getRpcs(app, "chat.send").length).toBe(0);

  // Live streaming Markdown + Stop cancel
  await app.press("id:fix-emit-delta-1");
  await app.press("id:fix-emit-delta-2");
  await waitFor(() => app.layout("id:side-pane-streaming-md") !== null);
  expect(app.layout("id:side-composer-stop-btn")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("任期（Term）");
  expect(app.texts().join("\n")).toContain("多数派投票完成选主");

  await app.press("id:side-composer-stop-btn");
  await waitFor(() => getRpcs(app, "sideThread.cancel").length === 1);
  expect(getRpcs(app, "sideThread.cancel")[0]!.params.threadId).toBe("side-1");

  // 3. Full ModelPicker inside SideChat Composer
  await app.press("id:side-composer-model-btn");
  await waitFor(
    () =>
      app.layout("id:side-composer-model-popover") !== null &&
      app.layout("id:side-composer-model-follow-main") !== null &&
      app.layout("id:side-picker-model-picker") !== null,
  );
  await app.press("id:side-composer-model-follow-main");
  await waitFor(() => app.layout("id:side-composer-model-popover") === null);

  // 4. Trigger `/side <question>` from MAIN Composer -> creates #2 and sends without touching chat.send
  await app.type("id:chat-composer-input", "/side 解释一下 Raft 选主");
  await app.press("id:chat-send-btn");
  await waitFor(
    () =>
      getRpcs(app, "sideThread.send").length === 2 &&
      app.layout("id:side-pane-tab-side-2") !== null,
  );
  expect(getRpcs(app, "chat.send").length).toBe(0);
  expect(getRpcs(app, "sideThread.send")[1]!.params.threadId).toBe("side-2");
  expect(getRpcs(app, "sideThread.send")[1]!.params.text).toBe("解释一下 Raft 选主");

  // 5. Create parallel #3, type draft in #3, switch to #1 and #2
  await app.press("id:side-pane-new-btn");
  await waitFor(() => app.layout("id:side-pane-tab-side-3") !== null);
  await app.type("id:side-composer-input", "保留的草稿文本");

  await app.press("id:side-pane-tab-side-1");
  await waitFor(() => app.texts().join("\n").includes("帮我对比下两种实现"));

  await app.press("id:side-pane-tab-side-2");
  await waitFor(() => app.texts().join("\n").includes("解释一下 Raft 选主"));

  // 6. Cross-Page Collapsed Navigation:
  // Once messages exist, minimize button uses "collapse to top bar & keep chat" copy
  expect(app.accessibility("id:side-pane-minimize-btn")?.label).toBe(
    t("zh", "sideThread.minimizeA11y"),
  );
  // Minimize button collapses RightPane back to Overview WITHOUT destroying threads; TopBar shows "Side · 生成中 ×3"
  await app.press("id:side-pane-minimize-btn");
  await waitFor(
    () =>
      app.layout("id:side-chat-pane") === null &&
      app.layout("id:topbar-sidechat-nav-pill") !== null,
  );
  // C-260: TopBar nav pill is visibly laid out strictly inside viewport bounds on main chat page
  const navWrapMain = app.layout("id:topbar-sidechat-nav-wrap")!;
  expect(navWrapMain).not.toBeNull();
  expect(navWrapMain.width).toBeGreaterThan(60);
  expect(navWrapMain.height).toBe(30);
  expect(navWrapMain.x).toBeGreaterThanOrEqual(0);
  expect(navWrapMain.x + navWrapMain.width).toBeLessThanOrEqual(1280);
  expect(app.texts().join("\n")).toContain("Side · 生成中");
  expect(app.texts().join("\n")).toContain("×3");

  // Navigate across CenterStage (Memory), RightPane (Settings), and LeftSidebar (Worker) -> ZERO extra sideThread.list RPCs
  const listCountBeforeNav = getRpcs(app, "sideThread.list").length;
  await app.press("id:stage-tab-memory");
  await app.press("id:topbar-settings-btn");
  await app.press("id:fix-switch-worker");
  await waitFor(() => app.layout("id:topbar-sidechat-nav-pill") !== null);
  const navWrapCrossPage = app.layout("id:topbar-sidechat-nav-wrap")!;
  expect(navWrapCrossPage.width).toBeGreaterThan(60);
  expect(navWrapCrossPage.x).toBeGreaterThanOrEqual(0);
  expect(navWrapCrossPage.x + navWrapCrossPage.width).toBeLessThanOrEqual(1280);
  expect(app.texts().join("\n")).toContain("Side · 生成中");
  expect(getRpcs(app, "sideThread.list").length).toBe(listCountBeforeNav);

  // Click TopBar collapsed nav pill from Settings + Memory + Worker -> restores SideChat in RightPane with origin badge & draft!
  await app.press("id:topbar-sidechat-nav-pill");
  await waitFor(() => app.layout("id:side-chat-pane") !== null);
  expect(app.layout("id:side-pane-origin-badge")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("ANNA");

  // Switch back to Global ANNA & verify #3's draft survived cross-page collapse/restore
  await app.press("id:fix-switch-global");
  await app.press("id:side-pane-tab-side-3");
  await waitFor(() => app.texts().join("\n").includes("保留的草稿文本"));

  // Verify Composer left toolbar buttons share unified 26px height & alignment (attach, @, model picker, mode picker)
  // while SideChat & Annotation Preview live on the vertical rail (32x32 buttons)
  const attachBox = app.layout("id:composer-attach-btn")!;
  const mentionBox = app.layout("id:composer-mention-btn")!;
  const modelPickerBox = app.layout("id:composer-model-picker-btn")!;
  const railSideBtnBox = app.layout("id:rail-sidechat-btn")!;
  const railVrBtnBox = app.layout("id:rail-visual-review-btn")!;
  expect(app.layout("id:composer-side-btn")).toBeNull();
  expect(app.layout("id:composer-visual-review-btn")).toBeNull();
  expect(attachBox.height).toBe(26);
  expect(mentionBox.height).toBe(26);
  expect(modelPickerBox.height).toBe(26);
  expect(Math.abs(attachBox.y - modelPickerBox.y)).toBeLessThanOrEqual(1);
  expect(railSideBtnBox.height).toBe(32);
  expect(railVrBtnBox.height).toBe(32);
  expect(Math.abs(railSideBtnBox.x - railVrBtnBox.x)).toBeLessThanOrEqual(1);

  // Switch back to #2, finish reply, press Esc -> collapses to "Side · 已回复"
  await app.press("id:side-pane-tab-side-2");
  await app.press("id:fix-emit-finish");
  await waitFor(() => app.layout("id:side-pane-bring-back-latest") !== null);
  // Zero explicit inline Quote button on assistant replies (handled via right-click context menu)
  expect(app.layout("id:side-pane-quote-a2")).toBeNull();
  expect(app.texts().join("\n")).toContain("通过随机选举超时与多数派投票保证单一 Leader");

  await app.keyboard.press("escape");
  await waitFor(
    () =>
      app.layout("id:side-chat-pane") === null &&
      app.layout("id:topbar-sidechat-nav-pill") !== null,
  );
  expect(app.texts().join("\n")).toContain("Side · 已回复");

  // Bilingual EN check on TopBar collapsed nav pill & expanded RightPane SideChat
  await app.press("id:fix-locale-en");
  await waitFor(() => app.texts().join("\n").includes("Side · Replied"));
  await app.press("id:topbar-sidechat-nav-pill");
  await waitFor(() => app.layout("id:side-chat-pane") !== null);
  expect(app.texts().join("\n")).toContain("Bring back");
  expect(app.texts().join("\n")).toContain("Include main context");
  expect(app.texts().join("\n")).toContain("Burn on close");
  await app.press("id:fix-locale-zh");
  await waitFor(() => app.texts().join("\n").includes("带回主线"));

  // 7. Quote inside SideChat + 「带回主线」 into main Composer (switches CenterStage back to chat & populates composer-quotes-bar)
  await app.press("id:side-pane-bring-back-latest");
  await waitFor(() => app.layout("id:composer-quotes-bar") !== null);
  expect(app.texts().join("\n")).toContain("Raft 通过随机选举超时与多数派投票保证单一 Leader");

  await app.type("id:chat-composer-input", "按这个结论继续");
  await app.press("id:chat-send-btn");
  await waitFor(() => getRpcs(app, "chat.send").length === 1);
  const mainText = String(getRpcs(app, "chat.send")[0]!.params.text ?? "");
  expect(mainText).toContain("> ");
  expect(mainText).toContain("Raft");
  expect(mainText).toContain("按这个结论继续");

  // 8. Burn-after-reading Close = Destroy:
  // 8a. Individual tab `×` destroys ONLY #3
  await app.press("id:side-pane-tab-close-side-3");
  await waitFor(() => app.layout("id:side-pane-tab-side-3") === null);
  expect(getRpcs(app, "sideThread.close").some((r) => r.params.threadId === "side-3")).toBe(true);
  expect(app.layout("id:side-chat-pane")).not.toBeNull();

  // 8b. RightPane header `×` (side-pane-close-btn) destroys ALL remaining threads (#1, #2), exits side_chat & removes TopBar nav pill!
  await app.press("id:side-pane-close-btn");
  await waitFor(
    () =>
      app.layout("id:side-chat-pane") === null &&
      app.layout("id:topbar-sidechat-nav-pill") === null,
  );
  expect(getRpcs(app, "sideThread.close").length).toBe(3);

  // 8c. TopBar collapsed nav pill `×` burns SideChat directly from collapsed state on any page!
  await app.press("id:rail-sidechat-btn");
  await waitFor(() => app.layout("id:side-chat-pane") !== null);
  await app.press("id:side-pane-minimize-btn");
  await waitFor(
    () =>
      app.layout("id:side-chat-pane") === null &&
      app.layout("id:topbar-sidechat-nav-close") !== null,
  );
  await app.press("id:topbar-sidechat-nav-close");
  await waitFor(() => app.layout("id:topbar-sidechat-nav-pill") === null);
  expect(getRpcs(app, "sideThread.close").length).toBe(4);
});
