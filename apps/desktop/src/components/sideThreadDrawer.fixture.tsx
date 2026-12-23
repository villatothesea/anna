/**
 * Headless E2E UI fixture for RightPane SideChat (`C-248`):
 * Mounts the real integrated `TopBar` + `CenterStage` (`ChatView` + tabs) + `RightPane`
 * (`SideChatPane` + `Overview` + `Files` + `Settings`) with a deterministic in-memory
 * `AnnaClient` implementing the full `sideThread.list/create/send/cancel/close` RPC contract
 * and transient `sideThread.updated`, `sideThread.delta`, and `sideThread.closed` events.
 */
import { host, mount, signal, Text, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import type { SideMessageDTO, SideThreadDTO } from "../client/sideThreadStore";
import type { AnnaClient, DaemonConnectionState } from "../client/types";
import { NORD_DARK, NORD_LIGHT, type ThemeMode } from "../theme/nord";
import { CenterStage } from "./CenterStage";
import { RightPane } from "./RightPane";
import { TopBar } from "./TopBar";

export default function SideChatPaneFixture() {
  let serverListener: ((ev: unknown) => void) | undefined;
  let threadSeq = 1;
  let msgSeq = 1;
  let turnSeq = 1;

  const threads = new Map<string, SideThreadDTO>();
  const themeMode = signal<ThemeMode>("dark");
  const palette = () => (themeMode() === "light" ? NORD_LIGHT : NORD_DARK);

  const emitTransient = (type: string, payload: Record<string, unknown>) => {
    serverListener?.({
      seqId: 0,
      transient: true,
      ts: Date.now(),
      type,
      payload,
    });
  };

  const cloneThread = (th: SideThreadDTO): SideThreadDTO => ({
    ...th,
    messages: th.messages.map((m) => ({ ...m })),
  });

  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:49998/ws",
    getRuntimeInfo: () => null,
    async connect(onStateChange, onServerEvent) {
      serverListener = onServerEvent;
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc(method, params) {
      host.post("anna.rpc", { method, params: (params ?? {}) as Record<string, unknown> });
      return true;
    },
    async callRpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      const p = (params ?? {}) as Record<string, unknown>;
      host.post("anna.rpc", { method, params: p });

      if (method === "system.hello") {
        return {
          daemonVersion: "2.0.0",
          pid: 1,
          port: 49998,
          instanceId: "inst-side-pane",
          currentSeqId: 100,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "antigravity", globalMemoryVersion: 1 },
            recentAnnaMessages: [
              {
                id: "main-msg-1",
                seqId: 1,
                channel: "anna",
                senderKind: "anna",
                senderName: "ANNA",
                contentMd: "主线对话正常进行中。",
                createdAt: Date.now() - 60_000,
              },
            ],
            projects: [
              {
                id: "proj-1",
                name: "Demo Project",
                handle: "demo",
                rootPath: "E:/Demo",
                orchestratorCli: "antigravity",
                subAgents: [
                  {
                    id: "ag-1",
                    projectId: "proj-1",
                    code: "UI-1",
                    title: "Worker One",
                    branch: "wt/ui-1",
                    status: "waiting",
                    cliDriver: "antigravity",
                    createdAt: Date.now() - 120_000,
                    updatedAt: Date.now() - 10_000,
                  },
                ],
              },
            ],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
          },
        } as T;
      }

      if (method === "sideThread.list") {
        const filterKey =
          typeof p.parentConversationKey === "string" ? p.parentConversationKey.trim() : "";
        const list = Array.from(threads.values())
          .filter((th) => !filterKey || th.parentConversationKey === filterKey)
          .sort((a, b) => a.slotIndex - b.slotIndex)
          .map(cloneThread);
        return { threads: list } as T;
      }

      if (method === "sideThread.create") {
        const parentKey = String(p.parentConversationKey ?? "anna:global");
        const used = new Set<number>();
        for (const existing of threads.values()) {
          if (existing.parentConversationKey === parentKey) used.add(existing.slotIndex);
        }
        let slotIndex = 1;
        while (used.has(slotIndex)) slotIndex += 1;
        const id = `side-${threadSeq++}`;
        const now = Date.now();
        const created: SideThreadDTO = {
          id,
          parentConversationKey: parentKey,
          slotIndex,
          title: typeof p.title === "string" && p.title.trim() ? p.title.trim() : `旁白 #${slotIndex}`,
          status: "idle",
          activeTurnId: null,
          lastError: null,
          cliDriver: (p.cliDriver as SideThreadDTO["cliDriver"]) ?? "antigravity",
          modelId: typeof p.modelId === "string" ? p.modelId : "gemini-4-neon",
          messages: [],
          createdAt: now,
          updatedAt: now,
        };
        threads.set(id, created);
        const dto = cloneThread(created);
        emitTransient("sideThread.updated", { thread: dto });
        return { thread: dto } as T;
      }

      if (method === "sideThread.send") {
        const threadId = String(p.threadId ?? "");
        const rec = threads.get(threadId);
        if (!rec) throw new Error(`Side thread not found: ${threadId}`);
        const text = String(p.text ?? "").trim();
        const turnId = `sturn-${turnSeq++}`;
        const now = Date.now();
        const userMsg: SideMessageDTO = {
          id: `smsg-${msgSeq++}`,
          role: "user",
          text,
          ...(typeof p.quoteText === "string" && p.quoteText.trim()
            ? { quoteText: p.quoteText.trim() }
            : {}),
          ...(p.includeParentContext === true ? { includedParentContext: true } : {}),
          createdAt: now,
        };
        rec.messages.push(userMsg);
        if (rec.messages.filter((m) => m.role === "user").length === 1) {
          rec.title = text.slice(0, 28);
        }
        rec.status = "streaming";
        rec.activeTurnId = turnId;
        rec.lastError = null;
        rec.updatedAt = now;
        const dto = cloneThread(rec);
        emitTransient("sideThread.updated", { thread: dto });
        return { thread: dto, message: { ...userMsg }, turnId } as T;
      }

      if (method === "sideThread.cancel") {
        const threadId = String(p.threadId ?? "");
        const rec = threads.get(threadId);
        if (!rec) throw new Error(`Side thread not found: ${threadId}`);
        const wasStreaming = rec.status === "streaming";
        rec.status = "idle";
        rec.activeTurnId = null;
        rec.updatedAt = Date.now();
        if (wasStreaming) {
          rec.messages.push({
            id: `smsg-${msgSeq++}`,
            role: "assistant",
            text: "已截断的部分回复",
            aborted: true,
            createdAt: rec.updatedAt,
          });
        }
        const dto = cloneThread(rec);
        emitTransient("sideThread.updated", { thread: dto });
        return { cancelled: wasStreaming, thread: dto } as T;
      }

      if (method === "sideThread.close") {
        const threadId = String(p.threadId ?? "");
        const rec = threads.get(threadId);
        if (!rec) return { closed: false, threadId, parentConversationKey: null } as T;
        const parentKey = rec.parentConversationKey;
        threads.delete(threadId);
        emitTransient("sideThread.closed", {
          threadId,
          parentConversationKey: parentKey,
          closedAt: Date.now(),
        });
        return { closed: true, threadId, parentConversationKey: parentKey } as T;
      }

      if (method === "chat.send") return { turnId: "main-turn-1" } as T;
      if (method === "chat.history") return { messages: [], hasMore: false } as T;
      if (method === "skills.list") return { skills: [] } as T;
      if (method === "cli.usage") return { antigravityUsageQuotaEnabled: false, usage: {} } as T;
      if (method === "system.updateStatus") return { supported: false, available: false } as T;
      if (method === "audit.stats") {
        return { runningTurns: [], totalTurns: 0, totalToolCalls: 0, lastTurnDurationMs: null } as T;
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

  const store = createAnnaStore({ demoMode: false, client: fakeClient });
  store.setLocale("zh");
  void store.connectDaemon();

  const emitDeltaForFocused = (chunk: string) => {
    const cur = store.focusedSideThread();
    if (!cur) return;
    emitTransient("sideThread.delta", {
      threadId: cur.id,
      parentConversationKey: cur.parentConversationKey,
      turnId: cur.activeTurnId ?? "sturn-live",
      messageId: `smsg-stream-${cur.id}`,
      textDelta: chunk,
    });
  };

  const emitFinishForFocused = (finalMd: string) => {
    const cur = store.focusedSideThread();
    if (!cur) return;
    const rec = threads.get(cur.id);
    if (!rec) return;
    rec.status = "idle";
    rec.activeTurnId = null;
    rec.lastError = null;
    rec.updatedAt = Date.now();
    rec.messages.push({
      id: `smsg-done-${msgSeq++}`,
      role: "assistant",
      text: finalMd,
      createdAt: rec.updatedAt,
    });
    emitTransient("sideThread.updated", { thread: cloneThread(rec) });
  };

  return (
    <View
      style={{
        width: "100%",
        height: "100%",
        flexDirection: "column",
        backgroundColor: palette().bgBase,
      }}
    >
      {/* Compact deterministic test control strip */}
      <View
        style={{
          flexDirection: "row",
          gap: 6,
          paddingHorizontal: 8,
          paddingVertical: 4,
          backgroundColor: palette().bgSurface,
          borderBottomWidth: 1,
          borderBottomColor: palette().lineSubtle,
        }}
      >
        <View
          role="button"
          testID="fix-emit-delta-1"
          onPress={() => emitDeltaForFocused("Raft 通过**任期（Term）**")}
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
        >
          <Text style={{ fontSize: 10, color: palette().textMuted }}>delta1</Text>
        </View>
        <View
          role="button"
          testID="fix-emit-delta-2"
          onPress={() => emitDeltaForFocused("与多数派投票完成选主。")}
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
        >
          <Text style={{ fontSize: 10, color: palette().textMuted }}>delta2</Text>
        </View>
        <View
          role="button"
          testID="fix-emit-finish"
          onPress={() =>
            emitFinishForFocused(
              "结论：**Raft** 通过随机选举超时与多数派投票保证单一 Leader。",
            )
          }
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
        >
          <Text style={{ fontSize: 10, color: palette().textMuted }}>finish</Text>
        </View>
        <View
          role="button"
          testID="fix-stage-side-att"
          onPress={() => {
            const cur = store.focusedSideThread();
            if (!cur) return;
            store.stageSideThreadPayload(cur.id, {
              attachments: [
                {
                  id: "att-side-1",
                  name: "design-spec.md",
                  kind: "markdown",
                  mimeType: "text/markdown",
                  path: "E:\\Demo\\design-spec.md",
                  sizeBytes: 2048,
                },
              ],
            });
          }}
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
        >
          <Text style={{ fontSize: 10, color: palette().textMuted }}>att</Text>
        </View>
        <View
          role="button"
          testID="fix-switch-worker"
          onPress={() => store.selectSubAgent("proj-1", "ag-1")}
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
        >
          <Text style={{ fontSize: 10, color: palette().textMuted }}>worker</Text>
        </View>
        <View
          role="button"
          testID="fix-switch-global"
          onPress={() => store.selectGlobalAnna()}
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
        >
          <Text style={{ fontSize: 10, color: palette().textMuted }}>global</Text>
        </View>
        <View
          role="button"
          testID="fix-locale-en"
          onPress={() => store.setLocale("en")}
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
        >
          <Text style={{ fontSize: 10, color: palette().textMuted }}>en</Text>
        </View>
        <View
          role="button"
          testID="fix-locale-zh"
          onPress={() => store.setLocale("zh")}
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
        >
          <Text style={{ fontSize: 10, color: palette().textMuted }}>zh</Text>
        </View>
      </View>

      {/* TopBar (always visible across every page -> hosts Cross-Page SideChat Nav Pill) */}
      <TopBar
        store={store}
        palette={palette}
        themeMode={themeMode}
        onToggleTheme={() => themeMode.update((m) => (m === "dark" ? "light" : "dark"))}
        onToggleSettings={() => store.toggleSettingsPane()}
      />

      {/* CenterStage + RightPane Split Layout */}
      <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
        <View style={{ flex: 1, minWidth: 420, minHeight: 0 }}>
          <CenterStage store={store} palette={palette} themeMode={themeMode} />
        </View>
        <View style={{ width: 520, flexShrink: 0, minHeight: 0, padding: 8 }}>
          <RightPane
            store={store}
            palette={palette}
            themeMode={themeMode}
            onSetTheme={(m) => themeMode.set(m)}
            onRequestMerge={() => {}}
          />
        </View>
      </View>
    </View>
  );
}

mount(() => <SideChatPaneFixture />);
