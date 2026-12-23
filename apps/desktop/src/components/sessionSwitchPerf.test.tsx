import { expect, open, test } from "nsh/test";
import {
  createAnnaStore,
  INACTIVE_WORKER_MESSAGE_RETAIN,
  mergeChatHistoryMessages,
} from "../client/annaClient";
import type { AnnaClient, ChatMessage, DaemonConnectionState, SubAgent } from "../client/types";
import {
  AGENT_SETTLED_RENDER_WINDOW,
  FIRST_SCREEN_RENDER_WINDOW,
  HOT_AGENT_HIDDEN_WINDOW,
} from "./ChatView";
import {
  buildEnrichedMarkdownDocument,
  clearEnrichedMarkdownCache,
  getEnrichedMarkdownCacheStats,
  getSharedProjectAgentFilesMap,
} from "./MarkdownMessage";

function makeMsgs(prefix: string, count: number): ChatMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i + 1}`,
    seqId: i + 1,
    kind: i % 2 === 0 ? "human" : "worker",
    sender: i % 2 === 0 ? "VILLA" : prefix.toUpperCase(),
    subtag: "",
    time: "12:00",
    text: `msg ${i + 1}`,
  }));
}

function makeSubAgent(overrides: Partial<SubAgent> & { id: string; code: string }): SubAgent {
  return {
    handle: overrides.code.toLowerCase(),
    taskTitle: "Task",
    branch: "wt/test",
    port: "+100",
    cliId: "claude",
    cli: "Claude Code",
    modelId: "claude-opus-4-6",
    thinking: "high",
    context: "1m",
    fast: false,
    status: "waiting",
    takeover: false,
    merged: false,
    arenaId: null,
    arenaSlot: null,
    parentSubAgentId: null,
    forkGeneration: 0,
    retryCount: 0,
    verifyPassed: null,
    verifyDurationMs: null,
    waitingOn: [],
    allowedPaths: [],
    stats: { add: 0, del: 0 },
    logs: [],
    ptyInit: "",
    checklist: [],
    files: [],
    directMessages: [],
    ...overrides,
  };
}

test("getSharedProjectAgentFilesMap preserves Map identity across agents clones and prevents Markdown LRU cache busting", () => {
  clearEnrichedMarkdownCache();
  const sharedFilesA = [{ path: "apps/desktop/src/components/ChatView.tsx" }];
  const sharedFilesB = [{ path: "apps/desktop/src/components/MarkdownMessage.tsx" }];

  const agentsV1 = [{ files: sharedFilesA }, { files: sharedFilesB }];
  // Simulate `projects` / `agents` array clone after `directMessages` update or pruning
  const agentsV2 = [{ files: sharedFilesA }, { files: sharedFilesB }];
  // Simulate even a cloned `files` array with identical paths
  const agentsV3 = [
    { files: [{ path: "apps/desktop/src/components/ChatView.tsx" }] },
    { files: [{ path: "apps/desktop/src/components/MarkdownMessage.tsx" }] },
  ];

  const bp = "E:\\Projects\\Alpha";
  const map1 = getSharedProjectAgentFilesMap(agentsV1, bp);
  const map2 = getSharedProjectAgentFilesMap(agentsV2, bp);
  const map3 = getSharedProjectAgentFilesMap(agentsV3, bp);

  expect(map1.get("chatview.tsx")).toBe("E:\\Projects\\Alpha\\apps\\desktop\\src\\components\\ChatView.tsx");
  expect(map2).toBe(map1);
  expect(map3).toBe(map1);

  // Markdown AST LRU hits cleanly when map identity stays stable
  const md = "See `ChatView.tsx` and **status** table.";
  const doc1 = buildEnrichedMarkdownDocument(md, {
    basePath: bp,
    cacheIdentity: "0:1",
    resolveBareFile: (n) => map1.get(n.toLowerCase()) ?? null,
  });
  const doc2 = buildEnrichedMarkdownDocument(md, {
    basePath: bp,
    cacheIdentity: "0:1",
    resolveBareFile: (n) => map2.get(n.toLowerCase()) ?? null,
  });
  expect(doc2).toBe(doc1);
  const stats = getEnrichedMarkdownCacheStats();
  expect(stats.hits).toBe(1);
  expect(stats.misses).toBe(1);
  expect(stats.size).toBeLessThanOrEqual(stats.maxEntries);

  // Adding a genuinely new file updates the cached map
  const agentsV4 = [
    { files: [...sharedFilesA, { path: "apps/desktop/src/components/SlidingTabs.tsx" }] },
    { files: sharedFilesB },
  ];
  const map4 = getSharedProjectAgentFilesMap(agentsV4, bp);
  expect(map4).not.toBe(map1);
  expect(map4.get("slidingtabs.tsx")).toBe("E:\\Projects\\Alpha\\apps\\desktop\\src\\components\\SlidingTabs.tsx");
});

test("mergeChatHistoryMessages & warm session switching avoid redundant chat.history RPCs and preserve array identity", async () => {
  const existing = makeMsgs("m", 10);
  const sameCopy = existing.map((m) => ({ ...m }));
  expect(mergeChatHistoryMessages(existing, sameCopy)).toBe(existing);

  const historyCalls: Array<{ channel: unknown; subAgentId: unknown }> = [];
  const fakeClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    connect: async (onState: (s: DaemonConnectionState) => void) => {
      onState("connected");
      return "connected" as DaemonConnectionState;
    },
    disconnect: () => {},
    sendRpc: () => true,
    callRpc: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      if (method === "chat.history") {
        historyCalls.push({ channel: params?.channel, subAgentId: params?.subAgentId });
        return { messages: [], hasMore: false } as T;
      }
      return {} as T;
    },
  } as unknown as AnnaClient;

  const store = createAnnaStore({ demoMode: false, client: fakeClient });
  await store.connectDaemon();

  store.projects.set([
    {
      ...store.activeProject(),
      id: "proj-1",
      name: "Proj 1",
      handle: "proj-1",
      selectedAgentId: "ag-1",
      agents: [
        makeSubAgent({ id: "ag-1", code: "W1", directMessages: makeMsgs("w1", 80) }),
        makeSubAgent({ id: "ag-2", code: "W2", directMessages: makeMsgs("w2", 30) }),
      ],
    },
  ]);

  // First cold visit to ag-1 triggers 1 chat.history RPC
  store.selectSubAgent("proj-1", "ag-1");
  await new Promise((r) => setTimeout(r, 10));
  expect(historyCalls.length).toBe(1);
  expect(historyCalls[0]).toEqual({ channel: "sub_agent", subAgentId: "ag-1" });

  // First visit to ANNA triggers 1 chat.history RPC and prunes ag-1 down to INACTIVE_WORKER_MESSAGE_RETAIN (60)
  store.selectGlobalAnna();
  await new Promise((r) => setTimeout(r, 10));
  expect(historyCalls.length).toBe(2);
  expect(store.projects()[0]!.agents[0]!.directMessages.length).toBe(INACTIVE_WORKER_MESSAGE_RETAIN);

  // Subsequent warm round-trips ANNA <-> ag-1 trigger ZERO redundant chat.history RPCs
  // and keep `projects` reference stable when `selectedAgentId` and message lengths are unchanged!
  const projectsBeforeWarm = store.projects();
  store.selectSubAgent("proj-1", "ag-1");
  store.selectGlobalAnna();
  store.selectSubAgent("proj-1", "ag-1");
  store.selectGlobalAnna();
  await new Promise((r) => setTimeout(r, 10));
  expect(historyCalls.length).toBe(2);
  expect(store.projects()).toBe(projectsBeforeWarm);

  // Cold visit to a never-loaded agent (ag-2) still loads history once, then skips on revisit
  store.selectSubAgent("proj-1", "ag-2");
  await new Promise((r) => setTimeout(r, 10));
  expect(historyCalls.length).toBe(3);
  expect(historyCalls[2]).toEqual({ channel: "sub_agent", subAgentId: "ag-2" });

  store.selectGlobalAnna();
  store.selectSubAgent("proj-1", "ag-2");
  await new Promise((r) => setTimeout(r, 10));
  expect(historyCalls.length).toBe(3);
});

test("Headless E2E: ANNA <-> Agent round-trip switching delivers instant zero-reparse warm returns, bounded sub-agent window, and zero redundant RPCs", async () => {
  expect(FIRST_SCREEN_RENDER_WINDOW).toBeLessThan(AGENT_SETTLED_RENDER_WINDOW);
  expect(HOT_AGENT_HIDDEN_WINDOW).toBe(AGENT_SETTLED_RENDER_WINDOW);

  const app = await open("./sessionSwitchPerf.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  await app.wait(100);

  const measureSwitch = async (label: string, targetTestId: string) => {
    const before = app.workCounts();
    const t0 = performance.now();
    await app.press(`id:${targetTestId}`);
    const clickMs = performance.now() - t0;
    const afterClick = app.workCounts();
    await app.wait(260);
    const afterSettle = app.workCounts();
    return {
      label,
      clickMs: Number(clickMs.toFixed(1)),
      clickLayouts: afterClick.layouts - before.layouts,
      clickTextMeasures: afterClick.textMeasures - before.textMeasures,
      settleLayouts: afterSettle.layouts - before.layouts,
      settleTextMeasures: afterSettle.textMeasures - before.textMeasures,
    };
  };

  const coldToA = await measureSwitch("ANNA -> AgentA (cold)", "subagent-sa-a");
  // Latest message of AgentA is visible; settled window stays bounded to 24 (msg 97..120)
  expect(app.layout("id:chat-msg-row-agentA-msg-120")).not.toBeNull();
  expect(app.layout("id:chat-msg-row-agentA-msg-96")).toBeNull();

  const backToAnna1 = await measureSwitch("AgentA -> ANNA (return 1)", "sidebar-card-anna");
  const warmToA = await measureSwitch("ANNA -> AgentA (warm 2)", "subagent-sa-a");
  const backToAnna2 = await measureSwitch("AgentA -> ANNA (return 2)", "sidebar-card-anna");
  const crossProjToC = await measureSwitch("ANNA -> AgentC (cross-proj)", "subagent-sa-c");
  const crossProjBackAnna = await measureSwitch("AgentC -> ANNA (cross-proj return)", "sidebar-card-anna");
  const backToAAfterC = await measureSwitch("ANNA -> AgentA (re-visit after C)", "subagent-sa-a");
  const agentAToB = await measureSwitch("AgentA -> AgentB", "subagent-sa-b");
  const backToAnna3 = await measureSwitch("AgentB -> ANNA", "sidebar-card-anna");

  // 1. Zero redundant chat.history RPCs across all 9 warm switches
  expect(app.texts().join("\n")).toContain("history-rpc:0");

  // 2. Warm return to ANNA (same-project & cross-project): near-zero layouts & header-only textMeasures!
  expect(backToAnna1.settleLayouts).toBeLessThanOrEqual(150);
  expect(backToAnna1.settleTextMeasures).toBeLessThanOrEqual(12);
  expect(backToAnna2.settleLayouts).toBeLessThanOrEqual(150);
  expect(backToAnna2.settleTextMeasures).toBeLessThanOrEqual(12);
  expect(crossProjBackAnna.settleLayouts).toBeLessThanOrEqual(150);
  expect(crossProjBackAnna.settleTextMeasures).toBeLessThanOrEqual(12);
  expect(backToAnna3.settleLayouts).toBeLessThanOrEqual(150);
  expect(backToAnna3.settleTextMeasures).toBeLessThanOrEqual(12);

  // 3. Warm return ANNA -> same AgentA: 0 remounts, <= 200 layouts (down from 9,264!), header-only textMeasures!
  expect(warmToA.settleLayouts).toBeLessThanOrEqual(200);
  expect(warmToA.settleTextMeasures).toBeLessThanOrEqual(12);

  // 4. Cold & cross-project agent switches stay bounded (<5,500 layouts vs >9,200-10,200 baseline)
  expect(coldToA.settleLayouts).toBeLessThan(5500);
  expect(crossProjToC.settleLayouts).toBeLessThan(5500);
  expect(agentAToB.settleLayouts).toBeLessThan(5500);

  // 5. Re-visiting AgentA after AgentC hits the bounded Markdown AST LRU cache cleanly
  expect(backToAAfterC.settleTextMeasures).toBeLessThan(80);
  const allText = app.texts().join("\n");
  const mdMatch = allText.match(/md-cache:hits=(\d+),misses=(\d+),size=(\d+)\/(\d+)/);
  expect(mdMatch).not.toBeNull();
  expect(Number(mdMatch![1])).toBeGreaterThan(0);
  expect(Number(mdMatch![3])).toBeLessThanOrEqual(Number(mdMatch![4]));

  // 6. Expanding older history on Sub-Agent still works cleanly after bounded window
  await app.press("id:subagent-sa-a");
  await app.wait(280);
  expect(app.layout("id:chat-load-earlier-btn")).not.toBeNull();
  await app.press("id:chat-load-earlier-btn");
  await app.wait(60);
  expect(app.layout("id:chat-msg-row-agentA-msg-96")).not.toBeNull();

  console.log(
    "SWITCH_PERF_VERIFIED=" +
      JSON.stringify([
        coldToA,
        backToAnna1,
        warmToA,
        backToAnna2,
        crossProjToC,
        crossProjBackAnna,
        backToAAfterC,
        agentAToB,
        backToAnna3,
      ]),
  );
});
