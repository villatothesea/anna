import "../client/registerDemoFixtures";
import { mount, signal, Text, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import type { ChatMessage, LiveToolStep } from "../client/types";
import { getThemePalette } from "../theme/nord";
import { ChatView } from "./ChatView";

function ChatScrollOscillationFixture() {
  const store = createAnnaStore({ demoMode: true });
  const palette = () => getThemePalette("dark");
  const chatWidth = signal(880);
  const mockStreaming = signal(false);
  const mockStreamingText = signal("");
  const mockLiveTools = signal<LiveToolStep[]>([]);

  const hugePara =
    "这是一段非常长的架构与代码排查说明，用来模拟真实对话里经常出现的超长分析回复。当右侧简报面板打开或者侧栏拖拽导致聊天区宽度收窄时，这一条消息的折行行数会几乎翻倍，单条高度增加超过四百像素。".repeat(
      22,
    );

  const initMsgs: ChatMessage[] = [];
  for (let i = 1; i <= 10; i += 1) {
    initMsgs.push({
      id: `osc-huge-${i}`,
      kind: "anna",
      sender: "ANNA",
      subtag: "",
      text: `### 超长分析 #${i}\n\n${hugePara}`,
      time: `10:${String(i).padStart(2, "0")}`,
    });
  }
  for (let i = 1; i <= 7; i += 1) {
    initMsgs.push({
      id: `osc-short-${i}`,
      kind: "human",
      sender: "VILLA",
      subtag: "",
      text: `短消息 #${i}`,
      time: `10:2${i}`,
    });
  }

  store.projects.update((ps) => ps.map((p) => ({ ...p, pendingDecisions: [] })));
  store.globalState.update((g) => ({ ...g, messages: initMsgs }));

  const baseIsStreaming = store.isStreaming;
  const baseStreamingText = store.streamingText;
  const baseLiveTools = store.activeChatLiveTools;
  const patchedStore = {
    ...store,
    isStreaming: () => mockStreaming() || baseIsStreaming(),
    streamingText: () => (mockStreaming() ? mockStreamingText() : baseStreamingText()),
    activeChatLiveTools: () => (mockLiveTools().length > 0 ? mockLiveTools() : baseLiveTools()),
    chatLiveToolsFor: (lvl: "global" | "agent") =>
      lvl === "global" && mockLiveTools().length > 0 ? mockLiveTools() : store.chatLiveToolsFor(lvl),
  };

  return (
    <View style={{ flex: 1, flexDirection: "column", backgroundColor: palette().bgBase }}>
      <View style={{ flexDirection: "row", gap: 8, padding: 4 }}>
        <View role="button" testID="osc-btn-narrow" onPress={() => chatWidth.set(440)}>
          <Text>Narrow</Text>
        </View>
        <View
          role="button"
          testID="osc-btn-pop-short"
          onPress={() => {
            store.globalState.update((g) => ({ ...g, messages: g.messages.slice(0, -1) }));
          }}
        >
          <Text>PopShort</Text>
        </View>
        <View
          role="button"
          testID="osc-btn-start-stream"
          onPress={() => {
            mockStreaming.set(true);
            mockLiveTools.set([
              {
                id: "osc-tool-1",
                toolName: "read_file",
                label: "read ChatView.tsx",
                status: "running",
                ts: Date.now(),
              },
            ]);
          }}
        >
          <Text>StartStream</Text>
        </View>
        <View
          role="button"
          testID="osc-btn-next-tool"
          onPress={() => {
            const cur = mockLiveTools();
            const nextIdx = cur.length + 1;
            mockLiveTools.set([
              ...cur.map((t) => ({ ...t, status: "ok" as const })),
              {
                id: `osc-tool-${nextIdx}`,
                toolName: "run_command",
                label: `step ${nextIdx}`,
                status: "running",
                ts: Date.now(),
              },
            ]);
          }}
        >
          <Text>NextTool</Text>
        </View>
        <View
          role="button"
          testID="osc-btn-delta"
          onPress={() => {
            mockStreaming.set(true);
            mockStreamingText.update(
              (s) =>
                `${s}${s ? "\n\n" : ""}流式回复内容增量块，验证发送消息与工具条更新期间零上下抖动。`,
            );
          }}
        >
          <Text>Delta</Text>
        </View>
      </View>
      <View style={{ flex: 1, minHeight: 0, width: chatWidth() }}>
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

mount(ChatScrollOscillationFixture);
