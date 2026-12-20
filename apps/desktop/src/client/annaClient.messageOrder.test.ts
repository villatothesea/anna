import { expect, test } from "nsh/test";
import {
  createAnnaStore,
  mergeChatHistoryMessages,
  sortChatMessages,
} from "./annaClient";
import type { AnnaClient, ChatMessage, DaemonConnectionState } from "./types";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function createControllableClient(
  rpcHandler: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
) {
  let onStateChange: ((s: DaemonConnectionState) => void) | null = null;
  let onServerEvent: ((ev: unknown) => void) | null = null;
  const noop = () => false;

  const client: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    async connect(cb, onEvent) {
      onStateChange = cb;
      onServerEvent = onEvent ?? null;
      cb("connecting");
      cb("connected");
      return "connected";
    },
    disconnect() {
      onStateChange?.("connecting");
    },
    sendRpc() {
      return true;
    },
    async callRpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      return (await rpcHandler(method, params)) as T;
    },
    openInIde: async () => false,
    hookList: noop,
    hookUpsert: noop,
    hookDelete: noop,
    hookToggle: noop,
    hookTest: noop,
    scheduleList: noop,
    scheduleUpsert: noop,
    scheduleDelete: noop,
    scheduleToggle: noop,
    scheduleRunNow: noop,
    cliAccountStatus: noop,
    cliLogin: noop,
    cliLogout: noop,
    cliSwitchAccount: noop,
    cliAddAccount: noop,
  };

  return {
    client,
    setState(next: DaemonConnectionState) {
      onStateChange?.(next);
    },
    emit(ev: unknown) {
      onServerEvent?.(ev);
    },
  };
}

function withMockedNow<T>(initialMs: number, fn: (setNow: (ms: number) => void) => Promise<T>): Promise<T> {
  const originalNow = Date.now;
  let currentMs = initialMs;
  Date.now = () => currentMs;
  return fn((ms) => {
    currentMs = ms;
  }).finally(() => {
    Date.now = originalNow;
  });
}

test("annaClient: RPC-failed opt-human & sys-err stay at original chronological position across subsequent turns and history merges", async () => {
  await withMockedNow(3_000, async (setNow) => {
    let failNextSend = true;
    const serverHistory: Array<Record<string, unknown>> = [
      {
        id: "anna-1",
        seqId: 10,
        channel: "anna",
        senderKind: "human",
        senderName: "YOU",
        contentMd: "earlier question",
        createdAt: 1_000,
      },
      {
        id: "anna-2",
        seqId: 11,
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "earlier answer",
        createdAt: 2_000,
      },
    ];

    const ctrl = createControllableClient(async (method, params) => {
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 100,
          port: 48219,
          instanceId: "inst-1",
          currentSeqId: 100,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "claude", globalMemoryVersion: 1 },
            recentAnnaMessages: serverHistory.slice(),
            projects: [],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
          },
        };
      }
      if (method === "chat.history") {
        if (typeof params?.beforeSeqId === "number") {
          return {
            messages: [
              {
                id: "anna-0",
                seqId: 5,
                channel: "anna",
                senderKind: "anna",
                senderName: "ANNA",
                contentMd: "oldest history",
                createdAt: 500,
              },
            ],
            hasMore: false,
          };
        }
        return { messages: serverHistory.slice(), hasMore: true };
      }
      if (method === "chat.send") {
        if (failNextSend) {
          failNextSend = false;
          throw new Error("RPC timeout");
        }
        return { message: { id: "ok" } };
      }
      return {};
    });

    const store = createAnnaStore({
      demoMode: false,
      client: ctrl.client,
      reconnectBaseDelayMs: 60_000,
      bootProvidersMaxWaitMs: 0,
    });
    try {
      store.connectDaemon();
      ctrl.setState("connected");
      await tick(25);

      // Round 1: send fails with RPC Error at t=3000
      setNow(3_000);
      store.sendChatMessage("failed prompt");
      await tick(25);

      const afterFail = store.globalState().messages;
      const optFail = afterFail.find((m) => m.id.startsWith("opt-human-") && m.text === "failed prompt");
      const sysErr = afterFail.find((m) => m.id.startsWith("sys-err-"));
      expect(optFail).toBeDefined();
      expect(sysErr).toBeDefined();
      expect(typeof optFail!.createdAt).toBe("number");
      expect(typeof sysErr!.createdAt).toBe("number");
      expect(optFail!.createdAt).toBe(3_000);
      expect(sysErr!.createdAt!).toBeGreaterThanOrEqual(optFail!.createdAt!);

      // Round 2: normal send & live chat.message events at t=4000 / t=5000
      setNow(4_000);
      store.sendChatMessage("normal round 1");
      const r1Human = {
        id: "anna-3",
        seqId: 12,
        channel: "anna",
        senderKind: "human",
        senderName: "YOU",
        contentMd: "normal round 1",
        createdAt: 4_000,
      };
      const r1Anna = {
        id: "anna-4",
        seqId: 13,
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "reply round 1",
        createdAt: 5_000,
      };
      serverHistory.push(r1Human, r1Anna);
      ctrl.emit({ seqId: 12, type: "chat.message", payload: { message: r1Human }, ts: 4_000 });
      ctrl.emit({ seqId: 13, type: "chat.message", payload: { message: r1Anna }, ts: 5_000 });

      // Round 3: another normal round at t=6000 / t=7000
      setNow(6_000);
      store.sendChatMessage("normal round 2");
      const r2Human = {
        id: "anna-5",
        seqId: 14,
        channel: "anna",
        senderKind: "human",
        senderName: "YOU",
        contentMd: "normal round 2",
        createdAt: 6_000,
      };
      const r2Anna = {
        id: "anna-6",
        seqId: 15,
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "reply round 2",
        createdAt: 7_000,
      };
      serverHistory.push(r2Human, r2Anna);
      ctrl.emit({ seqId: 14, type: "chat.message", payload: { message: r2Human }, ts: 6_000 });
      ctrl.emit({ seqId: 15, type: "chat.message", payload: { message: r2Anna }, ts: 7_000 });
      await tick(20);

      // Trigger reconnect snapshot hydration + history pull (triggers mergeChatHistoryMessages + sortChatMessages)
      ctrl.setState("connecting");
      store.connectDaemon();
      await tick(25);

      const finalMsgs = store.globalState().messages;
      expect(finalMsgs.map((m) => m.id)).toEqual([
        "anna-1",
        "anna-2",
        optFail!.id,
        sysErr!.id,
        "anna-3",
        "anna-4",
        "anna-5",
        "anna-6",
      ]);
    } finally {
      store.disposeConnection();
    }
  });
});

test("annaClient: offline opt-human & sys-offline keep chronological place after reconnect and subsequent rounds (even when retrying same text)", async () => {
  await withMockedNow(3_000, async (setNow) => {
    const serverHistory: Array<Record<string, unknown>> = [
      {
        id: "anna-1",
        seqId: 10,
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "before offline",
        createdAt: 1_000,
      },
    ];

    const ctrl = createControllableClient(async (method) => {
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 100,
          port: 48219,
          instanceId: "inst-1",
          currentSeqId: 100,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "claude", globalMemoryVersion: 1 },
            recentAnnaMessages: serverHistory.slice(),
            projects: [],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
          },
        };
      }
      if (method === "chat.history") {
        return { messages: serverHistory.slice(), hasMore: false };
      }
      if (method === "chat.send") {
        return { message: { id: "ok" } };
      }
      return {};
    });

    const store = createAnnaStore({
      demoMode: false,
      client: ctrl.client,
      reconnectBaseDelayMs: 60_000,
      bootProvidersMaxWaitMs: 0,
    });
    try {
      // Connect once to load initial history, then go offline
      store.connectDaemon();
      ctrl.setState("connected");
      await tick(25);
      ctrl.setState("connecting");

      // Send while offline at t=3000
      setNow(3_000);
      store.sendChatMessage("retry me");
      await tick(10);

      const afterOffline = store.globalState().messages;
      const optOffline = afterOffline.find((m) => m.id.startsWith("opt-human-") && m.text === "retry me");
      const sysOffline = afterOffline.find((m) => m.id.startsWith("sys-offline-"));
      expect(optOffline).toBeDefined();
      expect(sysOffline).toBeDefined();
      expect(optOffline!.createdAt).toBe(3_000);
      expect(sysOffline!.createdAt!).toBeGreaterThanOrEqual(optOffline!.createdAt!);

      // Reconnect and retry the exact same text at t=5000 + receive server echo & reply
      store.connectDaemon();
      await tick(25);

      setNow(5_000);
      store.sendChatMessage("retry me");
      const retryHuman = {
        id: "anna-2",
        seqId: 11,
        channel: "anna",
        senderKind: "human",
        senderName: "YOU",
        contentMd: "retry me",
        createdAt: 5_000,
      };
      const retryReply = {
        id: "anna-3",
        seqId: 12,
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "succeeded after reconnect",
        createdAt: 6_000,
      };
      serverHistory.push(retryHuman, retryReply);
      ctrl.emit({ seqId: 11, type: "chat.message", payload: { message: retryHuman }, ts: 5_000 });
      ctrl.emit({ seqId: 12, type: "chat.message", payload: { message: retryReply }, ts: 6_000 });
      await tick(20);

      // Reconnect again to force another snapshot + history merge
      ctrl.setState("connecting");
      store.connectDaemon();
      await tick(25);

      const finalMsgs = store.globalState().messages;
      expect(finalMsgs.map((m) => m.id)).toEqual([
        "anna-1",
        optOffline!.id,
        sysOffline!.id,
        "anna-2",
        "anna-3",
      ]);
    } finally {
      store.disposeConnection();
    }
  });
});

test("sortChatMessages & mergeChatHistoryMessages: undated local rows stay anchored to their occurrence position and never drift to bottom", () => {
  const existing: ChatMessage[] = [
    { id: "m-1", kind: "human", sender: "YOU", subtag: "", time: "10:01", text: "first", createdAt: 1_000, seqId: 1 },
    { id: "opt-human-legacy", kind: "human", sender: "YOU", subtag: "", time: "10:02", text: "failed" },
    { id: "sys-err-legacy", kind: "system", sender: "SYSTEM", subtag: "RPC Error", time: "10:02", text: "发送失败" },
    { id: "m-2", kind: "human", sender: "YOU", subtag: "", time: "10:03", text: "second", createdAt: 2_000, seqId: 2 },
  ];

  const incoming: ChatMessage[] = [
    { id: "m-0", kind: "anna", sender: "ANNA", subtag: "", time: "10:00", text: "older", createdAt: 500, seqId: 0 },
    { id: "m-3", kind: "anna", sender: "ANNA", subtag: "", time: "10:04", text: "third", createdAt: 3_000, seqId: 3 },
  ];

  const merged = mergeChatHistoryMessages(existing, incoming);
  expect(merged.map((m) => m.id)).toEqual([
    "m-0",
    "m-1",
    "opt-human-legacy",
    "sys-err-legacy",
    "m-2",
    "m-3",
  ]);

  // Leading undated rows (before any dated message) also stay at the top instead of drifting to bottom
  const leadingUndated: ChatMessage[] = [
    { id: "opt-first", kind: "human", sender: "YOU", subtag: "", time: "10:00", text: "first fail" },
    { id: "sys-first", kind: "system", sender: "SYSTEM", subtag: "离线", time: "10:00", text: "offline" },
    { id: "m-10", kind: "human", sender: "YOU", subtag: "", time: "10:05", text: "later", createdAt: 5_000, seqId: 10 },
    { id: "m-11", kind: "anna", sender: "ANNA", subtag: "", time: "10:06", text: "reply", createdAt: 6_000, seqId: 11 },
  ];
  expect(sortChatMessages(leadingUndated).map((m) => m.id)).toEqual([
    "opt-first",
    "sys-first",
    "m-10",
    "m-11",
  ]);
});
