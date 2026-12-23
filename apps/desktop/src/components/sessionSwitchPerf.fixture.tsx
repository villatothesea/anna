import { mount, signal, Text, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, ChatMessage, DaemonConnectionState, Project, SubAgent } from "../client/types";
import { getEnrichedMarkdownCacheStats } from "./MarkdownMessage";
import { WorkbenchShell } from "../WorkbenchApp";

function makeRichMessage(
  prefix: string,
  idx: number,
  senderKind: "human" | "anna" | "worker",
  sender: string,
): ChatMessage {
  const isHuman = senderKind === "human";
  const text = isHuman
    ? `第 ${idx} 轮需求：请核查 \`ChatView.tsx\` 和 \`MarkdownMessage.tsx\` 的切换耗时，确保无卡顿。`
    : [
        `### 执行报告 #${idx}`,
        `已定位 **${prefix}** 第 ${idx} 轮渲染链路，涉及 \`apps/desktop/src/components/ChatView.tsx\` 与 \`MarkdownMessage.tsx\`。`,
        "",
        "| 指标 | 数值 | 状态 |",
        "| --- | --- | --- |",
        `| 轮次 | #${idx} | 正常 |`,
        `| 耗时 | ${(idx % 17) + 2}ms | 达标 |`,
        "",
        "```ts",
        `export function step_${prefix.replace(/[^a-zA-Z0-9]/g, "_")}_${idx}(n: number): number {`,
        `  return n * 2 + ${idx};`,
        "}",
        "```",
        "",
        `- 已核对 \`SlidingTabs.tsx\` 的保活层与偏移计算`,
        `- 已确认内存裁剪与缓存命中路径`,
      ].join("\n");

  return {
    id: `${prefix}-msg-${idx}`,
    seqId: idx,
    kind: senderKind,
    sender,
    subtag: isHuman ? "" : "claude-opus-4-6 · high",
    time: `10:${String(idx % 60).padStart(2, "0")}`,
    text,
  };
}

function makeRichServerPayload(
  prefix: string,
  count: number,
  channel: "anna" | "sub_agent",
  projectId?: string,
  subAgentId?: string,
) {
  const baseTs = 1797300000000;
  return Array.from({ length: count }, (_, idx0) => {
    const idx = idx0 + 1;
    const isHuman = idx % 2 === 1;
    const msg = makeRichMessage(
      prefix,
      idx,
      isHuman ? "human" : channel === "anna" ? "anna" : "worker",
      isHuman ? "VILLA" : channel === "anna" ? "ANNA" : prefix.toUpperCase(),
    );
    return {
      id: msg.id,
      seqId: idx,
      channel,
      projectId: projectId ?? null,
      subAgentId: subAgentId ?? null,
      senderKind: isHuman ? "human" : channel === "anna" ? "anna" : "worker",
      senderName: msg.sender,
      contentMd: msg.text,
      createdAt: baseTs + idx * 1000,
    };
  });
}

function makeSubAgent(overrides: Partial<SubAgent> & { id: string; code: string }): SubAgent {
  return {
    handle: overrides.code.toLowerCase(),
    taskTitle: `${overrides.code} task`,
    branch: `wt/${overrides.code.toLowerCase()}`,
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
    allowedPaths: ["**"],
    stats: { add: 120, del: 40 },
    logs: [],
    ptyInit: "",
    checklist: [
      { id: `${overrides.id}-c1`, title: "分析瓶颈", status: "done", updatedAt: 1797300000000 },
      { id: `${overrides.id}-c2`, title: "落地优化", status: "running", updatedAt: 1797300010000 },
    ],
    files: [
      {
        path: "apps/desktop/src/components/ChatView.tsx",
        flag: "M",
        language: "tsx",
        add: 50,
        del: 10,
        patch: "",
        comments: [],
      },
      {
        path: "apps/desktop/src/components/MarkdownMessage.tsx",
        flag: "M",
        language: "tsx",
        add: 30,
        del: 5,
        patch: "",
        comments: [],
      },
    ],
    directMessages: [],
    ...overrides,
  };
}

export function SessionSwitchPerfFixture() {
  const historyRpcCount = signal(0);
  const lastSyncMs = signal(0);
  const mdStatsTick = signal(0);

  const annaServerMsgs = makeRichServerPayload("anna", 120, "anna");
  const agentAServerMsgs = makeRichServerPayload("agentA", 120, "sub_agent", "proj-alpha", "sa-a");
  const agentBServerMsgs = makeRichServerPayload("agentB", 100, "sub_agent", "proj-alpha", "sa-b");
  const agentCServerMsgs = makeRichServerPayload("agentC", 100, "sub_agent", "proj-beta", "sa-c");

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
        historyRpcCount.update((n) => n + 1);
        if (params?.channel === "anna") {
          return { messages: annaServerMsgs, hasMore: false } as T;
        }
        if (params?.subAgentId === "sa-a") {
          return { messages: agentAServerMsgs, hasMore: false } as T;
        }
        if (params?.subAgentId === "sa-b") {
          return { messages: agentBServerMsgs, hasMore: false } as T;
        }
        if (params?.subAgentId === "sa-c") {
          return { messages: agentCServerMsgs, hasMore: false } as T;
        }
        return { messages: [], hasMore: false } as T;
      }
      if (method === "skills.list") return { skills: [] } as T;
      if (method === "cli.usage") return { antigravityUsageQuotaEnabled: false, usage: {} } as T;
      if (method === "system.updateStatus") return { supported: false, available: false } as T;
      if (method === "audit.stats") {
        return { runningTurns: [], totalTurns: 0, totalToolCalls: 0, lastTurnDurationMs: null } as T;
      }
      return {} as T;
    },
  } as unknown as AnnaClient;

  const store = createAnnaStore({ demoMode: false, client: fakeClient });
  void store.connectDaemon();
  store.dismissBootSplash();

  const annaMsgs = Array.from({ length: 120 }, (_, i) =>
    makeRichMessage("anna", i + 1, i % 2 === 0 ? "human" : "anna", i % 2 === 0 ? "VILLA" : "ANNA"),
  );
  const agentAMsgs = Array.from({ length: 120 }, (_, i) =>
    makeRichMessage("agentA", i + 1, i % 2 === 0 ? "human" : "worker", i % 2 === 0 ? "VILLA" : "FE-WORKER"),
  );
  const agentBMsgs = Array.from({ length: 100 }, (_, i) =>
    makeRichMessage("agentB", i + 1, i % 2 === 0 ? "human" : "worker", i % 2 === 0 ? "VILLA" : "BE-WORKER"),
  );
  const agentCMsgs = Array.from({ length: 100 }, (_, i) =>
    makeRichMessage("agentC", i + 1, i % 2 === 0 ? "human" : "worker", i % 2 === 0 ? "VILLA" : "QA-WORKER"),
  );

  store.globalState.update((g) => ({ ...g, messages: annaMsgs }));

  const baseProject = store.activeProject();
  const projects: Project[] = [
    {
      ...baseProject,
      id: "proj-alpha",
      name: "PROJECT ALPHA",
      handle: "alpha",
      path: "E:\\Projects\\Alpha",
      botKind: "dev",
      avatarId: "bot-01",
      accentIndex: 0,
      captainCliId: "claude",
      captainCli: "Claude Code",
      captainModelId: "claude-opus-4-6",
      captainThinking: "high",
      captainContext: "1m",
      captainFast: false,
      costSpent: 1.2,
      selectedAgentId: "sa-a",
      selectedFileIdx: 0,
      messages: [],
      agents: [
        makeSubAgent({ id: "sa-a", code: "FE-WORKER", status: "running", directMessages: agentAMsgs }),
        makeSubAgent({ id: "sa-b", code: "BE-WORKER", status: "running", directMessages: agentBMsgs }),
      ],
      arenas: [],
    },
    {
      ...baseProject,
      id: "proj-beta",
      name: "PROJECT BETA",
      handle: "beta",
      path: "E:\\Projects\\Beta",
      botKind: "dev",
      avatarId: "bot-02",
      accentIndex: 2,
      captainCliId: "codex",
      captainCli: "Codex",
      captainModelId: "gpt-5.4",
      captainThinking: "high",
      captainContext: "1m",
      captainFast: false,
      costSpent: 0.5,
      selectedAgentId: "sa-c",
      selectedFileIdx: 0,
      messages: [],
      agents: [
        makeSubAgent({ id: "sa-c", code: "QA-WORKER", status: "running", directMessages: agentCMsgs }),
      ],
      arenas: [],
    },
  ];

  store.projects.set(projects);
  store.activeProjectId.set("proj-alpha");
  store.chatHistoryState.set({
    anna: { loaded: true, loading: false, hasMore: false, oldestSeqId: 1 },
    "subagent:sa-a": { loaded: true, loading: false, hasMore: false, oldestSeqId: 1 },
    "subagent:sa-b": { loaded: true, loading: false, hasMore: false, oldestSeqId: 1 },
    "subagent:sa-c": { loaded: true, loading: false, hasMore: false, oldestSeqId: 1 },
  });

  const originalSelectGlobalAnna = store.selectGlobalAnna;
  const originalSelectSubAgent = store.selectSubAgent;

  store.selectGlobalAnna = () => {
    const t0 = performance.now();
    originalSelectGlobalAnna();
    lastSyncMs.set(Number((performance.now() - t0).toFixed(2)));
    mdStatsTick.update((n) => n + 1);
  };
  store.selectSubAgent = (projectId: string, agentId: string) => {
    const t0 = performance.now();
    originalSelectSubAgent(projectId, agentId);
    lastSyncMs.set(Number((performance.now() - t0).toFixed(2)));
    mdStatsTick.update((n) => n + 1);
  };

  const mdStatsLabel = () => {
    void mdStatsTick();
    const s = getEnrichedMarkdownCacheStats();
    return `md-cache:hits=${s.hits},misses=${s.misses},size=${s.size}/${s.maxEntries}`;
  };

  return (
    <View style={{ flex: 1, flexDirection: "column" }}>
      <View style={{ flexDirection: "row", gap: 8, height: 1, overflow: "hidden", opacity: 0.01 }}>
        <Text testID="perf-rpc-count">{`history-rpc:${historyRpcCount()}`}</Text>
        <Text testID="perf-last-sync-ms">{`sync-ms:${lastSyncMs()}`}</Text>
        <Text testID="perf-md-stats">{mdStatsLabel()}</Text>
      </View>
      <WorkbenchShell store={store} skipAutoConnect bootFadeDurationMs={0} />
    </View>
  );
}

mount(SessionSwitchPerfFixture);
