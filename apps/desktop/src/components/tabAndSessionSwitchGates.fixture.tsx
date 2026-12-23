import { host, mount, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import type {
  AnnaClient,
  ChatMessage,
  DaemonConnectionState,
  ExternalMcpServerDTO,
  Project,
  ReleaseRecord,
  RoleProfileDTO,
  SubAgent,
  TaskCardRecord,
} from "../client/types";
import { WorkbenchShell } from "../WorkbenchApp";

const BASE_TS = 1797400000000;

function makeRichMessage(
  prefix: string,
  idx: number,
  senderKind: "human" | "anna" | "worker",
  sender: string,
): ChatMessage {
  if (senderKind !== "human" && idx % 7 === 0) {
    return {
      id: `${prefix}-msg-${idx}`,
      seqId: idx,
      kind: "system",
      sender: "SYSTEM",
      subtag: "auto-wake",
      routedFrom: "subagent_autowake",
      time: `10:${String(idx % 60).padStart(2, "0")}`,
      text: `[ANNA SubAgent Auto-Wake] Worker FE-WORKER submitted handoff #${idx}\n- Status: review\n- Summary:\n### Handoff #${idx}\nVerified \`ChatView.tsx\` and \`SlidingTabs.tsx\`.`,
    };
  }
  const isHuman = senderKind === "human";
  const text = isHuman
    ? `第 ${idx} 轮需求：请核查 \`ChatView.tsx\`、\`SettingsPane.tsx\` 与 \`SlidingTabs.tsx\` 切换性能。`
    : [
        `### 执行报告 #${idx}`,
        `已完成 **${prefix}** 第 ${idx} 轮链路分析，涉及 \`apps/desktop/src/components/ChatView.tsx\` 与 \`MarkdownMessage.tsx\`。`,
        "",
        "| 维度 | 基线 | 目标 |",
        "| --- | --- | --- |",
        `| 轮次 | #${idx} | 正常 |`,
        `| 耗时 | ${(idx % 13) + 1}ms | <=2ms |`,
        `| 布局 | ${(idx % 9) + 12} | 达标 |`,
        "",
        "```ts",
        `export function verify_${prefix.replace(/[^a-zA-Z0-9]/g, "_")}_${idx}(n: number): number {`,
        `  return n * 2 + ${idx};`,
        "}",
        "```",
        "",
        `- 已核对 \`RightPane.tsx\` 冻结宽高与 \`SlidingTabs.tsx\` 保活`,
        `- 已确认 \`MarkdownMessage.tsx\` 缓存键稳定`,
      ].join("\n");

  return {
    id: `${prefix}-msg-${idx}`,
    seqId: idx,
    kind: senderKind,
    sender,
    subtag: isHuman ? "" : "gemini-4-neon · HIGH",
    time: `10:${String(idx % 60).padStart(2, "0")}`,
    text,
  };
}

function makeSubAgent(overrides: Partial<SubAgent> & { id: string; code: string }): SubAgent {
  return {
    handle: overrides.code.toLowerCase(),
    taskTitle: `${overrides.code} task`,
    branch: `wt/${overrides.code.toLowerCase()}`,
    port: "+100",
    cliId: "antigravity",
    cli: "Antigravity",
    modelId: "gemini-4-neon",
    thinking: "high",
    context: "1m",
    fast: false,
    status: "running",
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
      { id: `${overrides.id}-c1`, title: "分析切换瓶颈", status: "done", updatedAt: BASE_TS },
      { id: `${overrides.id}-c2`, title: "落地根治方案", status: "running", updatedAt: BASE_TS + 1000 },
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

function makeTaskCards(): TaskCardRecord[] {
  const cards: TaskCardRecord[] = [];
  const projectIds = ["proj-alpha", "proj-beta", "proj-gamma"] as const;
  for (let i = 1; i <= 34; i++) {
    const projectId = projectIds[(i - 1) % projectIds.length]!;
    const status: TaskCardRecord["status"] =
      i <= 6
        ? i % 2 === 0
          ? "review"
          : "running"
        : i <= 14
          ? "merged_unreleased"
          : i <= 26
            ? "released"
            : "archived";
    const ts = BASE_TS + i * 60_000;
    cards.push({
      id: `tc-gate-${i}`,
      projectId,
      seq: i,
      code: `C-${String(i).padStart(3, "0")}`,
      subAgentId: projectId === "proj-alpha" ? "sa-a" : projectId === "proj-beta" ? "sa-c" : "sa-d",
      workerCode: projectId === "proj-alpha" ? "FE-WORKER" : projectId === "proj-beta" ? "QA-WORKER" : "OPS-WORKER",
      fromCardId: null,
      releaseId: status === "released" ? `rel-${((i - 15) % 4) + 1}` : null,
      kind: "code",
      title: `轮次卡 C-${String(i).padStart(3, "0")} 性能回归验证`,
      goalSummary: `验证 ${projectId} 在真实规模工作区下的无卡顿切换。`,
      items: [
        { id: `chk-${i}-1`, title: "核心实现", checked: status !== "running", updatedAt: ts },
        { id: `chk-${i}-2`, title: "无头验收", checked: status !== "running" && status !== "review", updatedAt: ts },
      ],
      feedbackMd: status === "running" ? null : "已通过全量无头校验。",
      livePhase: status === "running" ? "coding" : null,
      liveSummary: status === "running" ? "正在执行回归验证" : null,
      status,
      baseCommit: "0000111122223333",
      headCommit: "aaaabbbbccccdddd",
      commits: ["aaaabbbbccccdddd"],
      mergedCommit: status === "running" || status === "review" ? null : "deadbeef12345678",
      diffAdd: 42 + i,
      diffDel: 10 + (i % 7),
      changedFiles: ["apps/desktop/src/components/ChatView.tsx"],
      verifyPassed: status === "running" ? null : true,
      affectedChannels: ["portable"],
      releasedChannels: status === "released" ? ["portable"] : [],
      branch: `wt/card-${i}`,
      isolationMode: "worktree",
      cliDriver: "antigravity",
      modelId: "gemini-4-neon",
      thinking: "high",
      allowedPaths: ["apps/desktop/**"],
      createdAt: ts,
      updatedAt: ts + 5000,
      mergedAt: status === "running" || status === "review" ? null : ts + 4000,
      releasedAt: status === "released" ? ts + 5000 : null,
      archivedAt: status === "archived" ? ts + 6000 : null,
    });
  }
  return cards;
}

function makeReleases(): ReleaseRecord[] {
  return Array.from({ length: 4 }, (_, idx) => ({
    id: `rel-${idx + 1}`,
    projectId: idx % 2 === 0 ? "proj-alpha" : "proj-beta",
    seq: idx + 1,
    code: `R-${String(idx + 1).padStart(3, "0")}`,
    status: "released",
    profileId: "portable",
    profileName: "便携版",
    profileMode: "script",
    profileKind: "local",
    targetCommit: "deadbeef12345678",
    prevReleaseCommit: "0000111122223333",
    cardIds: [`tc-gate-${15 + idx * 3}`, `tc-gate-${16 + idx * 3}`, `tc-gate-${17 + idx * 3}`],
    channels: ["portable"],
    untrackedCommits: [],
    artifacts: [],
    summaryMd: "例行发版校验完成。",
    errorMessage: null,
    archivedAt: null,
    releasedAt: BASE_TS + idx * 300_000 + 5000,
    createdAt: BASE_TS + idx * 300_000,
    updatedAt: BASE_TS + idx * 300_000,
    finishedAt: BASE_TS + idx * 300_000 + 5000,
  }));
}

function makeMcpServers(): ExternalMcpServerDTO[] {
  return Array.from({ length: 6 }, (_, i) => ({
    id: `mcp-${i + 1}`,
    name: `mcp-service-${i + 1}`,
    description: `External MCP service #${i + 1}`,
    transport: i % 2 === 0 ? "stdio" : "http",
    command: i % 2 === 0 ? "npx" : null,
    args: i % 2 === 0 ? ["-y", `@anna/mcp-${i + 1}`] : [],
    env: {},
    url: i % 2 === 1 ? `https://mcp-${i + 1}.example.local/sse` : null,
    headers: {},
    enabled: i < 5,
    scope: "global",
    bindings: { groupIds: [], projectIds: [], subAgentIds: [] },
    createdAt: BASE_TS,
    updatedAt: BASE_TS,
  }));
}

function makeRoleProfiles(): RoleProfileDTO[] {
  return Array.from({ length: 6 }, (_, i) => ({
    id: `role-${i + 1}`,
    code: `ROLE-${i + 1}`,
    name: `工程角色 #${i + 1}`,
    description: `专注模块 ${i + 1} 的自动化研发与回归验收`,
    isolationMode: "worktree",
    primaryModel: {
      cli: i % 2 === 0 ? "antigravity" : "codex",
      modelId: i % 2 === 0 ? "gemini-4-neon" : "gpt-5.4",
      thinking: "high",
      context: "1m",
      fast: false,
    },
    fallbackModel: null,
    rolePrompt: `You are Role #${i + 1}.`,
    skills: [],
    createdAt: BASE_TS,
    updatedAt: BASE_TS,
  }));
}

/**
 * C-050: `audit.list` in the daemon's real wire shape (`{ items: [{ scope, item }] }`), 300 rows as the
 * ledger renders (the earlier flat `{ entries }` shape parsed to 0 rows and hid the Audit mount cost).
 */
function makeAuditEntries(count = 300) {
  return Array.from({ length: count }, (_, i) => {
    const isAnna = i % 3 === 0;
    return {
      scope: isAnna
        ? { kind: "anna", id: "anna", name: "ANNA", projectId: null }
        : { kind: "subagent", id: "sa-a", name: "FE-WORKER", projectId: "proj-alpha" },
      item: {
        id: `aud-${i + 1}`,
        turnId: `turn-${Math.floor(i / 4) + 1}`,
        ts: BASE_TS + i * 2000,
        kind: i % 4 === 0 ? "thought" : "tool",
        title: `Audit event #${i + 1}`,
        detail: `Detail for event #${i + 1}`,
        ...(i % 4 === 0 ? {} : { toolName: "read_file", args: `{"path":"src/file-${i}.ts"}` }),
        status: "ok",
        durationMs: 120 + (i % 50),
      },
    };
  });
}

/**
 * C-050 × C-051: the daemon's `audit.list` `view: "compact"` wire shape — columnar summary rows
 * (no args / result / detail; `hasDetail` flags what `audit.getDetail` returns on expand).
 */
function toCompactAuditList(entries: ReturnType<typeof makeAuditEntries>) {
  const scopes: (typeof entries)[number]["scope"][] = [];
  const scopeIdx = new Map<string, number>();
  const turnIds: string[] = [];
  const turnIdx = new Map<string, number>();
  const rows = entries.map(({ scope, item }) => {
    const sk = `${scope.kind}:${scope.id}`;
    if (!scopeIdx.has(sk)) scopeIdx.set(sk, scopes.push(scope) - 1);
    if (!turnIdx.has(item.turnId)) turnIdx.set(item.turnId, turnIds.push(item.turnId) - 1);
    const it = item as typeof item & { toolName?: string; args?: string };
    return [
      scopeIdx.get(sk)!,
      turnIdx.get(item.turnId)!,
      item.id,
      item.ts,
      item.kind,
      item.title,
      it.toolName ?? null,
      item.status,
      item.durationMs,
      it.args || item.detail ? 1 : 0,
    ];
  });
  return { items: [], hasMore: false, view: "compact", compact: { scopes, turnIds, rows } };
}

export function TabAndSessionSwitchGatesFixture() {
  const mcpList = makeMcpServers();
  const roles = makeRoleProfiles();
  const auditList = makeAuditEntries();
  const auditCompact = toCompactAuditList(auditList);
  const cardsList = makeTaskCards();
  const releasesList = makeReleases();
  const remoteConfigPayload = {
    hostId: "host-anna-bench",
    hostName: "ANNA-WORKSTATION",
    lanEnabled: true,
    lanUrl: "http://192.168.1.10:48219",
    relayEnabled: true,
    relayUrl: "wss://relay.anna.local",
    relayConnected: true,
    e2eeEnabled: true,
  };
  const remoteDevicesPayload = Array.from({ length: 3 }, (_, i) => ({
    id: `dev-${i + 1}`,
    name: `Mobile Device #${i + 1}`,
    platform: i === 0 ? "ios" : "android",
    pairedAt: BASE_TS,
    lastSeenAt: BASE_TS + 5000,
    online: i === 0,
  }));
  const remotePeersPayload = Array.from({ length: 2 }, (_, i) => ({
    id: `peer-${i + 1}`,
    hostId: `peer-host-${i + 1}`,
    hostName: `Workstation-${i + 2}`,
    connectionMode: "auto",
    lanUrl: `http://192.168.1.${20 + i}:48219`,
    relayUrl: "wss://relay.anna.local",
    online: true,
    lastSeenAt: BASE_TS + 4000,
  }));
  const fastshStatusPayload = {
    supported: true,
    installed: true,
    enabled: true,
    installing: false,
    source: "managed" as const,
    version: "0.8.2",
    binaryPath: "C:\\Users\\demo\\.anna\\bin\\fastsh.exe",
    managedPath: "C:\\Users\\demo\\.anna\\bin\\fastsh.exe",
    customBinaryPath: null,
    preset: "standard" as const,
    configHash: "abc123",
    reloadedIdleWorkers: 0,
    pendingRunningWorkers: 0,
    maxOutputBytes: 8800,
    rootFence: true,
    allowSymlinks: false,
    autoFallback: true,
    noBuiltin: "",
    fallbackEncoding: "utf-8",
    extraArgs: [] as string[],
  };

  const fakeClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    connect: async (onState: (s: DaemonConnectionState) => void, onEvent?: (evt: unknown) => void) => {
      // C-050: the headless gate feeds live daemon events (`chat.trace` storms) through the real handler.
      if (onEvent) host.on("gate.event", (data) => onEvent(data));
      onState("connected");
      return "connected" as DaemonConnectionState;
    },
    disconnect: () => {},
    sendRpc: () => true,
    callRpc: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      host.post("anna.rpc", { method, params });
      if (method === "chat.history") return { messages: [], hasMore: false } as T;
      if (method === "skills.list") return { skills: [] } as T;
      if (method === "skills.catalog") {
        return {
          revision: 1,
          catalogHash: "gate-skills-hash",
          annaSkillsDir: "C:\\Users\\demo\\.anna\\skills",
          entries: [
            {
              id: "mskill_gate_1",
              slug: "agent-reach",
              name: "agent-reach",
              description: "Cross-platform read-only reader for web content.",
              managed: true,
              readOnly: false,
              enabled: true,
              source: "anna-managed",
              originKind: "github_repo",
              canonicalPath: "C:\\Users\\demo\\.anna\\skills\\agent-reach",
              skillMdPath: "C:\\Users\\demo\\.anna\\skills\\agent-reach\\SKILL.md",
              skillMdSha256: "1111222233334444",
              scope: "global",
              bindings: { groupIds: [], projectIds: [], subAgentIds: [] },
              groupId: "sgrp_1",
              tags: ["research"],
              cliTargets: ["antigravity", "codex", "opencode"],
              cliSyncStates: [
                { cli: "antigravity", targeted: true, active: true, linkMode: "junction", targetPath: null },
                { cli: "codex", targeted: true, active: true, linkMode: "junction", targetPath: null },
                { cli: "opencode", targeted: true, active: true, linkMode: "junction", targetPath: null },
              ],
              hasScripts: false,
              hasOpenAiYaml: false,
              allowImplicitInvocation: true,
              updateAvailable: false,
              duplicateLocations: [],
              healthIssues: [],
              sizeBytes: 1200,
              updatedAt: 1797150000000,
            },
          ],
          groups: [
            { id: "sgrp_1", name: "Research", color: null, sortOrder: 0, createdAt: 1, updatedAt: 1 },
          ],
          allTags: ["research"],
          summary: {
            total: 1,
            enabled: 1,
            managed: 1,
            updatesAvailable: 0,
            issuesCount: 0,
            reclaimableDuplicateBytes: 0,
          },
          scannedAt: 1797150000000,
        } as T;
      }
      if (method === "skills.inspect") {
        return {
          entry: null,
          bodyMd: "# Skill",
          rawFrontmatter: "name: agent-reach",
          files: [{ relPath: "SKILL.md", sizeBytes: 1200, kind: "entrypoint" }],
          totalFolderBytes: 1200,
          securityScan: { highestRisk: "none", requiresDecisionApproval: false, executableFiles: [], declaredMcpDependencies: [], risks: [] },
        } as T;
      }
      if (method === "cli.usage") return { antigravityUsageQuotaEnabled: false, usage: {} } as T;
      if (method === "system.updateStatus") return { supported: false, available: false } as T;
      if (method === "audit.stats" || method === "audit.usageStats") {
        return {
          runningTurns: [],
          totalTurns: 40,
          totalToolCalls: 160,
          lastTurnDurationMs: 1200,
          totalInputTokens: 120000,
          totalOutputTokens: 45000,
          totalCostUsd: 1.42,
          byModel: [],
          byCli: [],
          byScope: [],
        } as T;
      }
      if (method === "taskCard.list") return { cards: cardsList } as T;
      if (method === "release.list") return { releases: releasesList } as T;
      if (method === "roleProfile.list") return { profiles: roles } as T;
      if (method === "audit.list") {
        return (params?.view === "compact" ? auditCompact : { items: auditList, hasMore: false }) as T;
      }
      if (method === "audit.getDetail" || method === "audit.get") {
        return { entry: auditList.find((e) => e.item.id === params?.id) ?? null } as T;
      }
      if (method === "mcp.list") return { servers: mcpList } as T;
      if (method === "remote.getConfig") return { config: remoteConfigPayload } as T;
      if (method === "remote.listDevices") return { devices: remoteDevicesPayload } as T;
      if (method === "remote.listPeers") return { peers: remotePeersPayload } as T;
      if (method === "fastsh.getStatus") return fastshStatusPayload as T;
      if (method === "plugin.package.list") return { plugins: [], pendingInstallPaths: [] } as T;
      if (method === "plugin.package.checkUpdates") return { checkedAt: Date.now(), updates: [] } as T;
      if (method === "plugin.package.getAssociationStatus" || method === "plugin.association.status") {
        return { supported: true, registered: true, exePath: "C:\\ANNA\\ANNA.exe" } as T;
      }
      return {} as T;
    },
  } as unknown as AnnaClient;

  const store = createAnnaStore({ demoMode: false, client: fakeClient });
  void store.connectDaemon();
  store.dismissBootSplash();

  const annaMsgs = Array.from({ length: 150 }, (_, i) =>
    makeRichMessage("anna", i + 1, i % 2 === 0 ? "human" : "anna", i % 2 === 0 ? "VILLA" : "ANNA"),
  );
  const agentAMsgs = Array.from({ length: 120 }, (_, i) =>
    makeRichMessage("agentA", i + 1, i % 2 === 0 ? "human" : "worker", i % 2 === 0 ? "VILLA" : "FE-WORKER"),
  );
  const agentBMsgs = Array.from({ length: 120 }, (_, i) =>
    makeRichMessage("agentB", i + 1, i % 2 === 0 ? "human" : "worker", i % 2 === 0 ? "VILLA" : "BE-WORKER"),
  );
  const agentCMsgs = Array.from({ length: 100 }, (_, i) =>
    makeRichMessage("agentC", i + 1, i % 2 === 0 ? "human" : "worker", i % 2 === 0 ? "VILLA" : "QA-WORKER"),
  );
  const agentDMsgs = Array.from({ length: 80 }, (_, i) =>
    makeRichMessage("agentD", i + 1, i % 2 === 0 ? "human" : "worker", i % 2 === 0 ? "VILLA" : "OPS-WORKER"),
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
      captainCliId: "antigravity",
      captainCli: "Antigravity",
      captainModelId: "gemini-4-neon",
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
        makeSubAgent({ id: "sa-s1", code: "IDLE-1", status: "waiting", directMessages: [] }),
        makeSubAgent({ id: "sa-s2", code: "IDLE-2", status: "waiting", directMessages: [] }),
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
        makeSubAgent({ id: "sa-s3", code: "IDLE-3", status: "waiting", directMessages: [] }),
      ],
      arenas: [],
    },
    {
      ...baseProject,
      id: "proj-gamma",
      name: "PROJECT GAMMA",
      handle: "gamma",
      path: "E:\\Projects\\Gamma",
      botKind: "dev",
      avatarId: "bot-03",
      accentIndex: 4,
      captainCliId: "antigravity",
      captainCli: "Antigravity",
      captainModelId: "gemini-4-neon",
      captainThinking: "high",
      captainContext: "1m",
      captainFast: false,
      costSpent: 0.3,
      selectedAgentId: "sa-d",
      selectedFileIdx: 0,
      messages: [],
      agents: [
        makeSubAgent({ id: "sa-d", code: "OPS-WORKER", status: "running", directMessages: agentDMsgs }),
        makeSubAgent({ id: "sa-s4", code: "IDLE-4", status: "waiting", directMessages: [] }),
      ],
      arenas: [],
    },
  ];

  store.projects.set(projects);
  store.activeProjectId.set("proj-alpha");
  void store.refreshTaskCards();
  void store.refreshReleases();
  void store.refreshRoleProfiles();
  store.chatHistoryState.set({
    anna: { loaded: true, loading: false, hasMore: false, oldestSeqId: 1 },
    "subagent:sa-a": { loaded: true, loading: false, hasMore: false, oldestSeqId: 1 },
    "subagent:sa-b": { loaded: true, loading: false, hasMore: false, oldestSeqId: 1 },
    "subagent:sa-c": { loaded: true, loading: false, hasMore: false, oldestSeqId: 1 },
    "subagent:sa-d": { loaded: true, loading: false, hasMore: false, oldestSeqId: 1 },
  });

  return (
    <View style={{ flex: 1, flexDirection: "column" }}>
      <WorkbenchShell store={store} skipAutoConnect bootFadeDurationMs={0} />
    </View>
  );
}

mount(TabAndSessionSwitchGatesFixture);
