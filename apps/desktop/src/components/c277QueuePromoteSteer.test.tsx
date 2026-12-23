import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

let c277Seq = 98000;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
) {
  c277Seq += 1;
  await app.host.send("anna.event", {
    seqId: c277Seq,
    transient: false,
    ts: Date.now(),
    type,
    payload,
  });
}

function demoRpcPosts(app: Awaited<ReturnType<typeof open>>, method: string) {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> })
    .filter((p) => p?.method === method);
}

test("C-277 store: chat.queue.promote deferredToQueue preserves prioritized=true, surfaces inline notice, and clears notice when queue drains", async () => {
  let serverListener: ((ev: unknown) => void) | undefined;
  let promoteCalls = 0;

  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:50277/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    async connect(onStateChange, onServerEvent) {
      serverListener = onServerEvent;
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc: () => true,
    async callRpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 1,
          port: 50277,
          seqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            seqId: 1,
            projects: [],
            globalState: { messages: [] },
            queues: {},
          },
        } as T;
      }
      if (method === "chat.queue.promote") {
        promoteCalls += 1;
        const qId = String(params?.queueId ?? "q-1");
        return {
          promoted: true,
          deferredToQueue: true,
          deferReason: "replying",
          conversationKey: "anna:global",
          items: [
            {
              id: qId,
              conversationKey: "anna:global",
              channel: "anna",
              projectId: null,
              subAgentId: null,
              text: "这个是什么风格",
              mode: "queue",
              prioritized: true,
              createdAt: Date.now(),
            },
          ],
        } as T;
      }
      return {} as T;
    },
    openInIde: async () => false,
    hookList: () => false,
    hookUpsert: () => false,
    hookDelete: () => false,
    hookToggle: () => false,
    hookTest: () => false,
    scheduleList: () => false,
    scheduleUpsert: () => false,
    scheduleDelete: () => false,
    scheduleToggle: () => false,
    scheduleRunNow: () => false,
    cliAccountStatus: () => false,
    cliLogin: () => false,
    cliLogout: () => false,
    cliSwitchAccount: () => false,
    cliAddAccount: () => false,
  };

  const store = createAnnaStore({
    client: fakeClient,
    demoMode: false,
    reconnectBaseDelayMs: 60_000,
    bootProvidersMaxWaitMs: 0,
  });

  try {
    await store.connectDaemon();
    await new Promise((r) => setTimeout(r, 10));

    // Active reply is streaming on anna:global
    serverListener?.({
      seqId: 2,
      transient: true,
      ts: Date.now(),
      type: "chat.delta",
      payload: {
        channel: "anna",
        turnId: "turn-c277-1",
        senderName: "ANNA",
        textDelta: "后台 2 并发逐批跑完，完成会自动通知你。",
      },
    });
    serverListener?.({
      seqId: 3,
      transient: true,
      ts: Date.now(),
      type: "chat.queueUpdated",
      payload: {
        conversationKey: "anna:global",
        items: [
          {
            id: "q-c277-1",
            conversationKey: "anna:global",
            channel: "anna",
            projectId: null,
            subAgentId: null,
            text: "这个是什么风格",
            mode: "queue",
            createdAt: Date.now(),
          },
        ],
      },
    });

    // While replying with no running tool, steer mode is honestly "priority_next" (reason: "replying")
    expect(store.activeConversationSteerMode()).toEqual({
      mode: "priority_next",
      reason: "replying",
    });

    // Promote updates item to prioritized=true (NOT snapping silently back to plain queue) and surfaces notice
    store.promoteQueueItem("q-c277-1");
    expect(store.activeChatQueue()[0]?.mode).toBe("queue");
    expect(store.activeChatQueue()[0]?.prioritized).toBe(true);

    await new Promise((r) => setTimeout(r, 20));
    expect(promoteCalls).toBe(1);
    expect(store.activeChatQueue()[0]?.mode).toBe("queue");
    expect(store.activeChatQueue()[0]?.prioritized).toBe(true);
    expect(store.queueActionNotice()?.conversationKey).toBe("anna:global");
    expect(store.queueActionNotice()?.reason).toBe("replying");
    expect(store.queueActionNotice()?.message).toMatch(/已置顶|moved to front/i);

    // When a running tool starts after narration text, steer mode flips back to interrupt_steer
    serverListener?.({
      seqId: 0,
      transient: true,
      ts: Date.now(),
      type: "chat.trace",
      payload: {
        scope: { kind: "anna", id: "anna", name: "ANNA" },
        item: {
          id: "tool-c277-1",
          ts: Date.now(),
          kind: "tool",
          title: "anna_inspect_worker",
          toolName: "anna_inspect_worker",
          status: "running",
        },
      },
    });
    expect(store.activeConversationSteerMode()).toEqual({
      mode: "interrupt_steer",
      reason: null,
    });

    // When queue empties, notice clears automatically
    serverListener?.({
      seqId: 5,
      transient: true,
      ts: Date.now(),
      type: "chat.queueUpdated",
      payload: {
        conversationKey: "anna:global",
        items: [],
      },
    });
    expect(store.activeChatQueue()).toEqual([]);
    expect(store.queueActionNotice()).toBeNull();
  } finally {
    store.clearQueueActionNotice();
    store.client.disconnect();
  }
});

test("C-277 headless UI: QueueStrip while replying shows '优先下一轮', transitions immediately to '下轮优先' + inline notice on click, and supports dismiss", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Reproduce exact screenshot state: ANNA streaming final reply + 1 queued message
  await emitDemoEvent(app, "chat.delta", {
    channel: "anna",
    turnId: "turn-ui-c277",
    senderName: "ANNA",
    textDelta: "后台 2 并发逐批跑完（大约 3~4 分钟），完成会自动通知你。",
  });
  await emitDemoEvent(app, "chat.queueUpdated", {
    conversationKey: "anna:global",
    items: [
      {
        id: "q-replying-1",
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        text: "这个是什么风格",
        mode: "queue",
        createdAt: Date.now(),
      },
    ],
  });

  expect(app.layout("id:chat-queue-strip")).not.toBeNull();
  expect(app.layout("id:chat-queue-steer-q-replying-1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("优先下一轮");
  expect(app.layout("id:chat-queue-prioritized-q-replying-1")).toBeNull();
  expect(app.layout("id:chat-queue-notice")).toBeNull();

  // Click the promote button -> immediately transitions to "下轮优先" pill + inline notice!
  await app.press("id:chat-queue-steer-q-replying-1");

  expect(demoRpcPosts(app, "chat.queue.promote").some((p) => p.params.queueId === "q-replying-1")).toBe(true);
  expect(app.layout("id:chat-queue-steer-q-replying-1")).toBeNull();
  expect(app.layout("id:chat-queue-prioritized-q-replying-1")).not.toBeNull();
  expect(app.layout("id:chat-queue-notice")).not.toBeNull();
  const afterTexts = app.texts().join("\n");
  expect(afterTexts).toContain("下轮优先");
  expect(afterTexts).toContain("当前正在流式回复，已置顶待本轮完成后立即优先处理");

  // Dismiss notice cleanly
  await app.press("id:chat-queue-notice-dismiss");
  expect(app.layout("id:chat-queue-notice")).toBeNull();
  // Prioritized pill remains visible until the turn finishes and drains it
  expect(app.layout("id:chat-queue-prioritized-q-replying-1")).not.toBeNull();
});
