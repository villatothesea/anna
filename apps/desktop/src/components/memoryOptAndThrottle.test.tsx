import { signal } from "nsh";
import { expect, test } from "nsh/test";
import {
  ARCHIVED_WORKER_MESSAGE_RETAIN,
  createAnnaStore,
  INACTIVE_WORKER_MESSAGE_RETAIN,
  trimPersistedMessageList,
} from "../client/annaClient";
import type { AnnaClient, ChatMessage, DaemonConnectionState, SubAgent } from "../client/types";
import { isDesktopWindowVisible, setDesktopWindowVisible } from "../client/windowVisibility";
import { AnnaSpinner, getActiveSpinnerClockCount } from "./AnnaSpinner";
import {
  canPreferDirectFileImageUri,
  estimateResolvedImageEntryBytes,
  ResolvedImageLruCache,
} from "./MarkdownMessage";

function makePersistedMessages(count: number, startSeq = 1): ChatMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `msg-${startSeq + i}`,
    seqId: startSeq + i,
    kind: i % 2 === 0 ? "human" : "worker",
    sender: i % 2 === 0 ? "You" : "WORKER",
    subtag: "",
    time: "12:00",
    text: `message ${startSeq + i}`,
  }));
}

function makeSubAgent(overrides: Partial<SubAgent>): SubAgent {
  return {
    id: "ag-1",
    code: "WORKER",
    role: "WORKER",
    taskTitle: "Task",
    cliId: "claude",
    cli: "Claude Code",
    modelId: "claude-opus-4-6",
    thinking: "high",
    context: "1m",
    fast: false,
    branch: "wt/test",
    port: "+100",
    status: "waiting",
    takeover: false,
    merged: false,
    arenaId: null,
    arenaSlot: null,
    allowedPaths: [],
    checklist: [],
    files: [],
    directMessages: [],
    ...overrides,
  } as SubAgent;
}

function makeConnectedStubClient(
  onCall: (method: string, params: unknown) => void,
): AnnaClient {
  return {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    connect: async (onState: (s: DaemonConnectionState) => void) => {
      onState("connected");
      return "connected" as DaemonConnectionState;
    },
    disconnect: () => {},
    sendRpc: (method: string, params: Record<string, unknown>) => {
      onCall(method, params);
      return true;
    },
    callRpc: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      onCall(method, params);
      if (method === "chat.history") {
        return { messages: [], hasMore: false } as T;
      }
      return {} as T;
    },
  } as unknown as AnnaClient;
}

test("ResolvedImageLruCache: enforces max entries, max byte budget, MRU promotion, and oversized dataUrl skip", () => {
  const cache = new ResolvedImageLruCache(3, 2000);

  cache.set("a::dark", "file:///E:/img/a.png");
  cache.set("b::dark", "file:///E:/img/b.png");
  cache.set("c::dark", "file:///E:/img/c.png");
  expect(cache.stats().entries).toBe(3);

  // Touch "a" to promote to MRU -> inserting "d" evicts oldest "b"
  expect(cache.get("a::dark")).toBe("file:///E:/img/a.png");
  cache.set("d::dark", "file:///E:/img/d.png");
  expect(cache.get("b::dark")).toBeUndefined();
  expect(cache.get("a::dark")).toBe("file:///E:/img/a.png");
  expect(cache.get("c::dark")).toBe("file:///E:/img/c.png");
  expect(cache.get("d::dark")).toBe("file:///E:/img/d.png");

  // Oversized data: URL (>50% of maxBytes) is NOT pinned
  const hugeDataUrl = `data:image/png;base64,${"A".repeat(600)}`;
  expect(estimateResolvedImageEntryBytes(hugeDataUrl)).toBeGreaterThan(1000);
  cache.set("huge::dark", hugeDataUrl);
  expect(cache.get("huge::dark")).toBeUndefined();
  expect(cache.stats().entries).toBe(3);

  // Byte budget eviction keeps totalBytes <= maxBytes
  const med1 = `data:image/svg+xml;base64,${"B".repeat(380)}`;
  const med2 = `data:image/svg+xml;base64,${"C".repeat(380)}`;
  const med3 = `data:image/svg+xml;base64,${"D".repeat(380)}`;
  cache.set("m1::dark", med1);
  cache.set("m2::dark", med2);
  cache.set("m3::dark", med3);
  expect(cache.stats().bytes).toBeLessThanOrEqual(2000);
  expect(cache.get("m3::dark")).toBe(med3);
});

test("canPreferDirectFileImageUri: prefers native raster local files, keeps SVG/ICO/BMP & remote/data on existing paths", () => {
  expect(canPreferDirectFileImageUri("E:\\shots\\preview.png")).toBe(true);
  expect(canPreferDirectFileImageUri("E:/shots/photo.jpg")).toBe(true);
  expect(canPreferDirectFileImageUri("E:/shots/photo.JPEG")).toBe(true);
  expect(canPreferDirectFileImageUri("file:///E:/shots/anim.webp")).toBe(true);
  expect(canPreferDirectFileImageUri("E:/shots/clip.gif")).toBe(true);

  expect(canPreferDirectFileImageUri("E:/icons/logo.svg")).toBe(false);
  expect(canPreferDirectFileImageUri("E:/icons/app.ico")).toBe(false);
  expect(canPreferDirectFileImageUri("E:/shots/raw.bmp")).toBe(false);
  expect(canPreferDirectFileImageUri("data:image/png;base64,abc")).toBe(false);
  expect(canPreferDirectFileImageUri("https://example.com/a.png")).toBe(false);
  expect(canPreferDirectFileImageUri("")).toBe(false);
});

test("AnnaSpinner visibility gating: pauses shared clock when hidden/inactive and resumes immediately when visible", () => {
  setDesktopWindowVisible(true);
  const paneVisible = signal(true);
  try {
    AnnaSpinner({ size: 12, stepIntervalMs: 1380, active: paneVisible });
    expect(getActiveSpinnerClockCount()).toBe(1);

    // Off-screen keep-alive pane pauses spinner clock
    paneVisible.set(false);
    expect(getActiveSpinnerClockCount()).toBe(0);

    // Returning to pane resumes spinner clock
    paneVisible.set(true);
    expect(getActiveSpinnerClockCount()).toBe(1);

    // Minimizing/hiding desktop window pauses spinner clock globally
    setDesktopWindowVisible(false);
    expect(getActiveSpinnerClockCount()).toBe(0);

    // Restoring desktop window resumes spinner clock immediately
    setDesktopWindowVisible(true);
    expect(getActiveSpinnerClockCount()).toBe(1);
  } finally {
    // Release clock cleanly before test finishes
    paneVisible.set(false);
    setDesktopWindowVisible(true);
  }
  expect(getActiveSpinnerClockCount()).toBe(0);
});

test("trimPersistedMessageList: preserves latest N messages and unsynced optimistic items without seqId", () => {
  const persisted = makePersistedMessages(100, 1);
  const res = trimPersistedMessageList(persisted, 20);
  expect(res.trimmedCount).toBe(80);
  expect(res.messages.length).toBe(20);
  expect(res.messages[0]!.seqId).toBe(81);
  expect(res.messages[19]!.seqId).toBe(100);
  expect(res.oldestKeptSeqId).toBe(81);

  const withOptimistic: ChatMessage[] = [
    { id: "opt-1", kind: "human", sender: "You", subtag: "", time: "12:00", text: "pending local" },
    ...makePersistedMessages(30, 10),
  ];
  const resOpt = trimPersistedMessageList(withOptimistic, 10);
  expect(resOpt.trimmedCount).toBe(20);
  expect(resOpt.messages[0]!.id).toBe("opt-1");
  expect(resOpt.messages.length).toBe(11);
  expect(resOpt.oldestKeptSeqId).toBe(30);

  const small = makePersistedMessages(10, 1);
  const resSmall = trimPersistedMessageList(small, 20);
  expect(resSmall.trimmedCount).toBe(0);
  expect(resSmall.messages).toBe(small);

  // retainCount = 0 evicts all persisted messages cleanly
  const resZero = trimPersistedMessageList(persisted, 0);
  expect(resZero.trimmedCount).toBe(100);
  expect(resZero.messages).toEqual([]);
  expect(resZero.oldestKeptSeqId).toBeNull();
});

test("createAnnaStore: prunes inactive/archived Worker messages on switch, updates history cursor, and syncs windowVisible", async () => {
  const rpcCalls: Array<{ method: string; params: unknown }> = [];
  const fakeClient = makeConnectedStubClient((method, params) => {
    rpcCalls.push({ method, params });
  });

  const store = createAnnaStore({ demoMode: false, client: fakeClient });
  await store.connectDaemon();

  expect(store.windowVisible()).toBe(true);
  expect(isDesktopWindowVisible()).toBe(true);
  store.setWindowVisibility(false);
  expect(store.windowVisible()).toBe(false);
  expect(isDesktopWindowVisible()).toBe(false);
  store.setWindowVisibility(true);
  expect(store.windowVisible()).toBe(true);
  expect(isDesktopWindowVisible()).toBe(true);

  const activeAgentMsgs = makePersistedMessages(90, 1);
  const inactiveAgentMsgs = makePersistedMessages(110, 100);
  const archivedAgentMsgs = makePersistedMessages(65, 300);

  store.projects.set([
    {
      ...store.activeProject(),
      id: "proj-1",
      name: "Proj 1",
      handle: "proj-1",
      selectedAgentId: "ag-active",
      agents: [
        makeSubAgent({
          id: "ag-active",
          code: "ACTIVE-W",
          branch: "wt/active",
          directMessages: activeAgentMsgs,
        }),
        makeSubAgent({
          id: "ag-inactive",
          code: "INACTIVE-W",
          branch: "wt/inactive",
          directMessages: inactiveAgentMsgs,
        }),
        makeSubAgent({
          id: "ag-archived",
          code: "ARCHIVED-W",
          branch: "wt/archived",
          status: "ok",
          archived: true,
          directMessages: archivedAgentMsgs,
        }),
      ],
    },
  ]);

  // Select ag-active -> prunes ag-inactive to 25 and ag-archived to 0, leaves ag-active untouched
  store.selectSubAgent("proj-1", "ag-active");
  const agentsAfter1 = store.projects()[0]!.agents;
  expect(agentsAfter1[0]!.directMessages.length).toBe(90);
  expect(agentsAfter1[1]!.directMessages.length).toBe(INACTIVE_WORKER_MESSAGE_RETAIN);
  expect(agentsAfter1[1]!.directMessages[0]!.seqId).toBe(185);
  expect(agentsAfter1[2]!.directMessages.length).toBe(ARCHIVED_WORKER_MESSAGE_RETAIN);

  expect(store.chatHistoryState()["subagent:ag-inactive"]).toEqual({
    loaded: false,
    loading: false,
    hasMore: true,
    oldestSeqId: 185,
  });
  expect(store.chatHistoryState()["subagent:ag-archived"]).toEqual({
    loaded: false,
    loading: false,
    hasMore: true,
    oldestSeqId: null,
  });

  // Switch back to Global ANNA -> now ag-active is also pruned cleanly to 25
  store.selectGlobalAnna();
  const agentsAfter2 = store.projects()[0]!.agents;
  expect(agentsAfter2[0]!.directMessages.length).toBe(INACTIVE_WORKER_MESSAGE_RETAIN);
  expect(agentsAfter2[0]!.directMessages[0]!.seqId).toBe(66);
  expect(store.chatHistoryState()["subagent:ag-active"]?.hasMore).toBe(true);
  expect(store.chatHistoryState()["subagent:ag-active"]?.oldestSeqId).toBe(66);
  expect(rpcCalls.some((c) => c.method === "chat.history")).toBe(true);
});
