import { expect, open, test } from "nsh/test";
import { signal } from "nsh";
import {
  createSideThreadController,
  parseSlashSideCommand,
  type SideThreadDTO,
} from "../client/sideThreadStore";
import { t } from "../i18n";
import { resolveSidePillSummary } from "./SideThreadDrawer";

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

test("parseSlashSideCommand & resolveSidePillSummary handle slash edge cases and bilingual pill states", () => {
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
});

test("createSideThreadController handles 5 RPCs, transient updated/delta/closed events & parentConversationKey isolation", async () => {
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

  // 2. create
  const created = await ctrl.createSideThread();
  expect(created?.id).toBe("side-2");
  expect(ctrl.activeSideThreads().map((th) => th.slotIndex)).toEqual([1, 2]);
  expect(ctrl.activeSideThreadId()).toBe("side-2");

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

  // 4. cancel & conversation switch isolation
  await ctrl.cancelSideThread("side-2");
  parentKey.set("subagent:ag-1");
  expect(ctrl.activeSideThreads().length).toBe(0);
  parentKey.set("anna:global");
  expect(ctrl.activeSideThreads().length).toBe(2);

  // 5. close + transient closed event
  await ctrl.closeSideThread("side-2");
  expect(ctrl.activeSideThreads().map((th) => th.id)).toEqual(["side-1"]);
  ctrl.ingestServerEvent("sideThread.closed", {
    threadId: "side-1",
    parentConversationKey: "anna:global",
    closedAt: 200,
  });
  expect(ctrl.activeSideThreads().length).toBe(0);
  expect(calls.map((c) => c.method)).toEqual([
    "sideThread.list",
    "sideThread.create",
    "sideThread.send",
    "sideThread.cancel",
    "sideThread.close",
  ]);
});

test("C-194 E2E UI: Composer /side button, /side slash command, #1/#2/+ switching, streaming delta, cancel, Esc pill, bring-back quote & burn-after-reading close", async () => {
  const app = await open("./sideThreadDrawer.fixture.tsx", {
    width: 1120,
    height: 820,
    platform: "windows",
    ...TELEMETRY_HOST,
  });

  await waitFor(() => app.layout("id:composer-side-btn") !== null);
  // Initially closed: zero drawer or pill nodes mounted
  expect(app.layout("id:side-drawer-card")).toBeNull();
  expect(app.layout("id:side-drawer-pill")).toBeNull();

  // 1. Click Composer `/side` button -> creates #1 and opens floating card strictly ABOVE Composer
  await app.press("id:composer-side-btn");
  await waitFor(() => app.layout("id:side-drawer-card") !== null && app.layout("id:side-drawer-tab-side-1") !== null);

  const cardBox = app.layout("id:side-drawer-card")!;
  const composerBox = app.layout("id:orca-composer-panel")!;
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(composerBox.y + 4);
  expect(app.texts().join("\n")).toContain("#1");
  expect(app.texts().join("\n")).toContain(t("zh", "sideThread.emptyHint"));

  // 2. Toggle "附带主对话摘要", send from inside drawer, stream delta chunks, then stop via cancel
  await app.press("id:side-drawer-context-toggle");
  await app.type("id:side-drawer-input", "帮我对比下两种实现");
  await app.press("id:side-drawer-send-btn");
  await waitFor(() => getRpcs(app, "sideThread.send").length === 1);

  const firstSideSend = getRpcs(app, "sideThread.send")[0]!.params;
  expect(firstSideSend.threadId).toBe("side-1");
  expect(firstSideSend.text).toBe("帮我对比下两种实现");
  expect(firstSideSend.includeParentContext).toBe(true);
  // Main chat queue must remain completely untouched
  expect(getRpcs(app, "chat.send").length).toBe(0);

  // Emit live streaming deltas and verify live Markdown rendering + Stop button
  await app.press("id:fix-emit-delta-1");
  await app.press("id:fix-emit-delta-2");
  await waitFor(() => app.layout("id:side-drawer-streaming-md") !== null);
  expect(app.layout("id:side-drawer-stop-btn")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("任期（Term）");
  expect(app.texts().join("\n")).toContain("多数派投票完成选主");

  // Click Stop -> invokes sideThread.cancel
  await app.press("id:side-drawer-stop-btn");
  await waitFor(() => getRpcs(app, "sideThread.cancel").length === 1);
  expect(getRpcs(app, "sideThread.cancel")[0]!.params.threadId).toBe("side-1");

  // 3. Trigger `/side <question>` from MAIN Composer -> auto-creates #2 and sends without touching main chat.send
  await app.type("id:chat-composer-input", "/side 解释一下 Raft 选主");
  await app.press("id:chat-send-btn");
  await waitFor(
    () =>
      getRpcs(app, "sideThread.send").length === 2 &&
      app.layout("id:side-drawer-tab-side-2") !== null,
  );
  expect(getRpcs(app, "chat.send").length).toBe(0);
  expect(getRpcs(app, "sideThread.send")[1]!.params.threadId).toBe("side-2");
  expect(getRpcs(app, "sideThread.send")[1]!.params.text).toBe("解释一下 Raft 选主");

  // 4. Click `+` to open parallel #3 and switch between #1 / #2 pills
  await app.press("id:side-drawer-new-btn");
  await waitFor(() => app.layout("id:side-drawer-tab-side-3") !== null);
  expect(app.texts().join("\n")).toContain("#3");

  await app.press("id:side-drawer-tab-side-1");
  await waitFor(() => app.texts().join("\n").includes("帮我对比下两种实现"));

  await app.press("id:side-drawer-tab-side-2");
  await waitFor(() => app.texts().join("\n").includes("解释一下 Raft 选主"));

  // 5. Minimize button while #2 is streaming -> collapses to Composer-top pill "Side · 生成中 ×3"
  await app.press("id:side-drawer-minimize-btn");
  await waitFor(() => app.layout("id:side-drawer-card") === null && app.layout("id:side-drawer-pill") !== null);
  expect(app.texts().join("\n")).toContain("Side · 生成中");
  expect(app.texts().join("\n")).toContain("×3");

  // Click minimized pill -> expands drawer again
  await app.press("id:side-drawer-pill");
  await waitFor(() => app.layout("id:side-drawer-card") !== null);

  // Finish #2's reply, then press Esc -> collapses to "Side · 已回复" pill
  await app.press("id:fix-emit-finish");
  await waitFor(() => app.layout("id:side-drawer-bring-back-latest") !== null);
  expect(app.texts().join("\n")).toContain("通过随机选举超时与多数派投票保证单一 Leader");

  await app.keyboard.press("escape");
  await waitFor(() => app.layout("id:side-drawer-card") === null && app.layout("id:side-drawer-pill") !== null);
  expect(app.texts().join("\n")).toContain("Side · 已回复");

  // Bilingual EN check on minimized pill & expanded drawer
  await app.press("id:fix-locale-en");
  await waitFor(() => app.texts().join("\n").includes("Side · Replied"));
  await app.press("id:side-drawer-pill");
  await waitFor(() => app.layout("id:side-drawer-card") !== null);
  expect(app.texts().join("\n")).toContain("Bring back");
  expect(app.texts().join("\n")).toContain("Include main context");
  await app.press("id:fix-locale-zh");
  await waitFor(() => app.texts().join("\n").includes("带回主线"));

  // 6. 「带回主线」-> inserts quote capsule into main Composer's `composer-quotes-bar` & minimizes drawer
  await app.press("id:side-drawer-bring-back-latest");
  await waitFor(() => app.layout("id:composer-quotes-bar") !== null && app.layout("id:side-drawer-card") === null);
  expect(app.texts().join("\n")).toContain("Raft 通过随机选举超时与多数派投票保证单一 Leader");

  // Sending from main Composer now sends the brought-back quote as a Markdown blockquote
  await app.type("id:chat-composer-input", "按这个结论继续");
  await app.press("id:chat-send-btn");
  await waitFor(() => getRpcs(app, "chat.send").length === 1);
  const mainText = String(getRpcs(app, "chat.send")[0]!.params.text ?? "");
  expect(mainText).toContain("> ");
  expect(mainText).toContain("Raft");
  expect(mainText).toContain("按这个结论继续");

  // 7. Conversation switch sync (anna:global -> subagent:ag-1 -> anna:global) fires ZERO extra sideThread.list RPCs
  const listCountBeforeSwitch = getRpcs(app, "sideThread.list").length;
  await app.press("id:fix-switch-worker");
  await waitFor(() => app.layout("id:side-drawer-pill") === null);
  expect(app.layout("id:side-drawer-card")).toBeNull();

  await app.press("id:fix-switch-global");
  await waitFor(() => app.layout("id:side-drawer-pill") !== null);
  expect(getRpcs(app, "sideThread.list").length).toBe(listCountBeforeSwitch);

  // 8. Burn-after-reading `×` close destroys threads one by one and removes drawer/pill when empty
  await app.press("id:side-drawer-pill");
  await waitFor(() => app.layout("id:side-drawer-card") !== null);

  await app.press("id:side-drawer-tab-close-side-3");
  await waitFor(() => app.layout("id:side-drawer-tab-side-3") === null);
  expect(getRpcs(app, "sideThread.close").some((r) => r.params.threadId === "side-3")).toBe(true);

  await app.press("id:side-drawer-tab-close-side-2");
  await waitFor(() => app.layout("id:side-drawer-tab-side-2") === null);

  await app.press("id:side-drawer-tab-close-side-1");
  await waitFor(
    () =>
      app.layout("id:side-drawer-card") === null &&
      app.layout("id:side-drawer-pill") === null,
  );
  expect(getRpcs(app, "sideThread.close").length).toBe(3);
});
