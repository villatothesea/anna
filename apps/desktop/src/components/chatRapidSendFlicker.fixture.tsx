import "../client/registerDemoFixtures";
import { mount, signal, Text, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import { setDesktopWindowFocused } from "../client/windowVisibility";
import type { ChatMessage, ChatQueueItem, LiveToolStep } from "../client/types";
import { getThemePalette } from "../theme/nord";
import {
  clearChatScrollDiagEvents,
  getChatScrollDiagEvents,
  setChatScrollDiagEnabled,
} from "../utils/chatScrollDiagnostics";
import { ChatView } from "./ChatView";

function makeRichAnnaReply(i: number): string {
  return [
    `### 第 ${i} 轮排查与架构分析`,
    "",
    `已完成 **模块 #${i}** 的定位，核心改动涉及 \`apps/desktop/src/components/ChatView.tsx\` 与 \`packages/daemon/src/rpc/command-bus.ts\`：`,
    "",
    "1. 检查虚拟化行高缓存与滚动贴底状态机的同步时机，避免在旧 `columnHeight` 下提前裁剪视口内消息。",
    "2. 核对连续发送消息、流式增量输出与服务端回声替换 `opt-human-*` 时的 key 稳定性与行挂载次数。",
    "3. 校验 `shiftEpochRowLayouts` 在 50 条滑动窗口前移时的坐标平移与视口基准对齐。",
    "",
    "```ts",
    `export function verifyRound_${i}(columnHeight: number, shiftY: number) {`,
    `  const adjustedColumnHeight = Math.max(0, columnHeight - shiftY);`,
    `  return { round: ${i}, adjustedColumnHeight, stable: true };`,
    "}",
    "```",
    "",
    "- 验收项 A：连续发送消息期间，视口内可见消息 **0 次闪灭/重挂载**。",
    "- 验收项 B：流式增量与工具状态条切换期间 **0 次高度振荡**。",
    "- 验收项 C：`commits` 与 `layouts` 保持在单帧门禁预算内。",
  ].join("\n");
}

function ChatRapidSendFlickerFixture() {
  const store = createAnnaStore({ demoMode: true });
  const palette = () => getThemePalette("dark");
  const mockStreaming = signal(false);
  const mockStreamingText = signal("");
  const mockLiveTools = signal<LiveToolStep[]>([]);
  const mockQueue = signal<ChatQueueItem[]>([]);
  const diagSnapshot = signal("");

  const msgs: ChatMessage[] = [];
  for (let i = 1; i <= 60; i += 1) {
    const isAnna = i % 2 === 0;
    msgs.push({
      id: `rapid-m-${i}`,
      kind: isAnna ? "anna" : "human",
      sender: isAnna ? "ANNA" : "VILLA",
      subtag: "",
      text: isAnna ? makeRichAnnaReply(i) : `第 ${i} 条消息：继续检查会话区渲染`,
      time: `10:${String(i % 60).padStart(2, "0")}`,
    });
  }

  store.projects.update((ps) => ps.map((p) => ({ ...p, pendingDecisions: [], messages: [] })));
  store.globalState.update((g) => ({ ...g, messages: msgs }));

  const baseIsStreaming = store.isStreaming;
  const baseStreamingText = store.streamingText;
  const baseLiveTools = store.activeChatLiveTools;
  const baseActiveQueue = store.activeChatQueue;
  const patchedStore = {
    ...store,
    allPendingDecisions: () => [],
    isStreaming: () => mockStreaming() || baseIsStreaming(),
    streamingText: () => (mockStreaming() ? mockStreamingText() : baseStreamingText()),
    activeChatLiveTools: () => (mockLiveTools().length > 0 ? mockLiveTools() : baseLiveTools()),
    chatLiveToolsFor: (lvl: "global" | "agent") =>
      lvl === "global" && mockLiveTools().length > 0 ? mockLiveTools() : store.chatLiveToolsFor(lvl),
    activeChatQueue: () => (mockQueue().length > 0 ? mockQueue() : baseActiveQueue()),
  };

  let seq = 60;
  return (
    <View style={{ flex: 1, flexDirection: "column", backgroundColor: palette().bgBase }}>
      <View style={{ flexDirection: "row", gap: 6, padding: 4 }}>
        <View
          role="button"
          testID="rapid-btn-append-human"
          onPress={() => {
            seq += 1;
            store.globalState.update((g) => ({
              ...g,
              messages: [
                ...g.messages,
                {
                  id: `rapid-m-${seq}`,
                  kind: "human",
                  sender: "VILLA",
                  subtag: "",
                  text: `连续发送 #${seq}`,
                  time: "11:00",
                },
              ],
            }));
          }}
        >
          <Text>AppendHuman</Text>
        </View>
        <View
          role="button"
          testID="rapid-btn-start-stream-and-interject"
          onPress={() => {
            seq += 1;
            const optId = `opt-human-${seq}`;
            const srvId = `srv-human-${seq}`;
            store.globalState.update((g) => ({
              ...g,
              messages: [
                ...g.messages,
                {
                  id: optId,
                  kind: "human",
                  sender: "VILLA",
                  subtag: "",
                  text: `实机流式插话 #${seq}`,
                  time: "11:01",
                },
              ],
            }));
            mockStreaming.set(true);
            mockLiveTools.set([
              {
                id: `rapid-tool-${seq}`,
                toolName: "read_file",
                label: "read ChatView.tsx",
                status: "running",
                ts: Date.now(),
              },
            ]);
            mockQueue.set([
              {
                id: `rapid-q-${seq}`,
                conversationKey: "anna:global",
                channel: "anna",
                projectId: null,
                subAgentId: null,
                text: `排队插话消息 #${seq}`,
                mode: "queue",
                routedFrom: null,
                createdAt: Date.now(),
              },
            ]);
            // Server echoes the human message, replacing opt-human-* id
            setTimeout(() => {
              store.globalState.update((g) => ({
                ...g,
                messages: g.messages.map((m) => (m.id === optId ? { ...m, id: srvId } : m)),
              }));
            }, 20);
          }}
        >
          <Text>StartStreamInterject</Text>
        </View>
        <View
          role="button"
          testID="rapid-btn-delta"
          onPress={() => {
            mockStreaming.set(true);
            mockStreamingText.update(
              (s) =>
                `${s}${s ? "\n\n" : ""}流式回复增量内容块，校验帧原子几何合批下 0 闪灭 0 振荡。`,
            );
          }}
        >
          <Text>Delta</Text>
        </View>
        <View
          role="button"
          testID="rapid-btn-finish-reply"
          onPress={() => {
            seq += 1;
            mockStreaming.set(false);
            mockStreamingText.set("");
            mockLiveTools.set([]);
            mockQueue.set([]);
            store.globalState.update((g) => ({
              ...g,
              messages: [
                ...g.messages,
                {
                  id: `rapid-m-${seq}`,
                  kind: "anna",
                  sender: "ANNA",
                  subtag: "",
                  text: makeRichAnnaReply(seq),
                  time: "11:02",
                },
              ],
            }));
          }}
        >
          <Text>FinishReply</Text>
        </View>
        <View
          role="button"
          testID="rapid-btn-diag-on"
          onPress={() => {
            setChatScrollDiagEnabled(true);
            clearChatScrollDiagEvents();
            diagSnapshot.set("");
          }}
        >
          <Text>DiagOn</Text>
        </View>
        <View
          role="button"
          testID="rapid-btn-diag-read"
          onPress={() => {
            const evs = getChatScrollDiagEvents();
            const counts: Record<string, number> = {};
            for (const e of evs) {
              counts[e.event] = (counts[e.event] ?? 0) + 1;
            }
            const tail = evs.slice(-10).map((e) => `${e.event}@${e.offsetY ?? ""}${e.detail ? `(${e.detail})` : ""}`);
            diagSnapshot.set(JSON.stringify({ total: evs.length, counts, tail }));
          }}
        >
          <Text>DiagRead</Text>
        </View>
        <View
          role="button"
          testID="rapid-btn-diag-off"
          onPress={() => {
            setChatScrollDiagEnabled(false);
            clearChatScrollDiagEvents();
          }}
        >
          <Text>DiagOff</Text>
        </View>
        <View
          role="button"
          testID="rapid-btn-win-blur"
          onPress={() => setDesktopWindowFocused(false)}
        >
          <Text>WinBlur</Text>
        </View>
        <View
          role="button"
          testID="rapid-btn-win-focus"
          onPress={() => setDesktopWindowFocused(true)}
        >
          <Text>WinFocus</Text>
        </View>
        <Text testID="rapid-diag-snapshot">{diagSnapshot()}</Text>
      </View>
      <View style={{ flex: 1, minHeight: 0 }}>
        <ChatView
          store={patchedStore as typeof store}
          palette={palette}
          themeMode={() => "dark"}
          isVisible={() => true}
        />
      </View>
    </View>
  );
}

mount(ChatRapidSendFlickerFixture);
