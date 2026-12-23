import "../client/registerDemoFixtures";
import { cleanup, mount, Scroll, signal, Text, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import type { ChatMessage } from "../client/types";
import { getThemePalette } from "../theme/nord";
import { ChatView } from "./ChatView";
import { SlidingTabs } from "./SlidingTabs";

const DEMO_TABS = [
  { id: "chat", label: "Chat", testID: "perf-tab-chat" },
  { id: "automations", label: "Automations", testID: "perf-tab-automations" },
  { id: "hooks", label: "Hooks", testID: "perf-tab-hooks" },
  { id: "memory", label: "Memory", testID: "perf-tab-memory" },
] as const;

type DemoTabId = (typeof DEMO_TABS)[number]["id"];

function makeBulkMessages(count: number): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 1; i <= count; i++) {
    const isAssistant = i % 2 === 0;
    const richBody = isAssistant
      ? [
          `### 阶段分析 #${i}`,
          `已完成 **模块 ${i}** 的上下文核对，关键路径位于 \`apps/desktop/src/components/ChatView.tsx\`。`,
          "",
          "```ts",
          `export function handleChunk_${i}(delta: number): number {`,
          `  const next = Math.max(0, delta + ${i});`,
          "  return next;",
          "}",
          "```",
          "",
          `- 校验项 A：滚动状态机锁定 \`followMode === true\``,
          `- 校验项 B：叠层保活避免 \`display: none\` 布局塌陷`,
        ].join("\n")
      : `Message number ${i} — 请检查第 ${i} 轮会话的滚动与渲染性能，确保切回对话不卡顿、不跳回旧历史。`;

    out.push({
      id: `bulk-msg-${i}`,
      kind: isAssistant ? "anna" : "human",
      sender: isAssistant ? "ANNA" : "VILLA",
      subtag: "",
      text: richBody,
      time: `10:${String(i % 60).padStart(2, "0")}`,
      trace: isAssistant && i % 6 === 0
        ? [
            {
              id: `trace-${i}-1`,
              turnId: `turn-${i}`,
              ts: 1700000000000 + i * 1000,
              kind: "tool",
              toolName: "read_file",
              title: `ChatView.tsx (${i})`,
              status: "ok",
            },
            {
              id: `trace-${i}-2`,
              turnId: `turn-${i}`,
              ts: 1700000000500 + i * 1000,
              kind: "tool",
              toolName: "run_command",
              title: "nsh check",
              status: "ok",
            },
          ]
        : undefined,
    });
  }
  // Add a collapsed cross-session auto-wake card as the latest message so it's inside the tail 50 window
  out.push({
    id: "bulk-msg-cross-1",
    kind: "system",
    sender: "SYSTEM",
    subtag: "auto-wake",
    routedFrom: "subagent_autowake",
    text: "[ANNA SubAgent Auto-Wake] 子代理 PERF-WORKER（开发）已提交交接 (anna_submit_handoff)\n- 状态：review\n- 交接摘要：\n## 惰性挂载验证\n这段 Markdown 只有在展开后才应该被挂载。",
    time: "11:00",
  });
  return out;
}

export function ChatPerfOptFixture() {
  const palette = () => getThemePalette("dark", "nord", "frost", "sharp");
  const activeTab = signal<DemoTabId>("chat");
  const chatMounts = signal(0);
  const chatUnmounts = signal(0);
  const autoMounts = signal(0);
  const autoUnmounts = signal(0);
  const memoryClicks = signal(0);

  const baseStore = createAnnaStore({ demoMode: true });
  baseStore.globalState.update((g) => ({
    ...g,
    messages: makeBulkMessages(120),
  }));
  const mockStreaming = signal(false);
  const mockStreamingText = signal("");
  const streamBurstSeq = signal(0);
  const memoryScrollEvents = signal(0);
  const store = {
    ...baseStore,
    isStreaming: () => mockStreaming() || baseStore.isStreaming(),
    streamingText: () => mockStreamingText() || baseStore.streamingText(),
  };

  function TrackedChatSlot() {
    chatMounts.update((n) => n + 1);
    cleanup(() => {
      chatUnmounts.update((n) => n + 1);
    });
    return (
      <View testID="tracked-chat-slot" style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
        <ChatView
          store={store}
          palette={palette}
          themeMode={() => "dark"}
          isVisible={() => activeTab() === "chat"}
        />
      </View>
    );
  }

  function TrackedAutoSlot() {
    autoMounts.update((n) => n + 1);
    cleanup(() => {
      autoUnmounts.update((n) => n + 1);
    });
    return (
      <View testID="tracked-auto-slot" style={{ flex: 1, padding: 12 }}>
        <Text>Automations Slot</Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, flexDirection: "column", backgroundColor: palette().bgBase }}>
      <View style={{ flexDirection: "row", gap: 12, padding: 6 }}>
        <Text testID="perf-chat-mounts">{`chat-mounts:${chatMounts()}`}</Text>
        <Text testID="perf-chat-unmounts">{`chat-unmounts:${chatUnmounts()}`}</Text>
        <Text testID="perf-auto-mounts">{`auto-mounts:${autoMounts()}`}</Text>
        <Text testID="perf-auto-unmounts">{`auto-unmounts:${autoUnmounts()}`}</Text>
        <Text testID="perf-memory-clicks">{`memory-clicks:${memoryClicks()}`}</Text>
        <Text testID="perf-memory-scrolls">{`memory-scrolls:${memoryScrollEvents()}`}</Text>
        <View
          role="button"
          testID="perf-push-new-msg"
          onPress={() => {
            store.globalState.update((g) => ({
              ...g,
              messages: [
                ...g.messages,
                {
                  id: "bulk-msg-live-after-memory",
                  kind: "anna",
                  sender: "ANNA",
                  subtag: "",
                  text: "切回对话后应自动贴底的新消息",
                  time: "11:05",
                },
              ],
            }));
          }}
        >
          <Text>PushMsg</Text>
        </View>
        <View
          role="button"
          testID="perf-stream-delta"
          onPress={() => {
            mockStreaming.set(true);
            const nextSeq = streamBurstSeq() + 1;
            streamBurstSeq.set(nextSeq);
            mockStreamingText.update(
              (prev) =>
                `${prev}${prev ? "\n\n" : ""}#### 流式增量块 #${nextSeq}\n\`\`\`ts\nconst seq = ${nextSeq};\n\`\`\``,
            );
          }}
        >
          <Text>StreamDelta</Text>
        </View>
      </View>
      <SlidingTabs
        tabs={() => DEMO_TABS}
        active={activeTab}
        onChange={(id) => {
          activeTab.set(id);
          store.centerTab.set(id);
        }}
        durationMs={0}
        keepAliveIds={["chat"]}
        palette={palette}
        contentTestID="perf-tabs-content"
        renderContent={(id) =>
          id === "chat" ? (
            <TrackedChatSlot />
          ) : id === "automations" ? (
            <TrackedAutoSlot />
          ) : id === "memory" ? (
            <View testID="tracked-memory-slot" style={{ flex: 1, minHeight: 0, padding: 12, gap: 8 }}>
              <Text>Memory Slot</Text>
              <View
                role="button"
                testID="memory-interactive-btn"
                onPress={() => memoryClicks.update((n) => n + 1)}
                style={{ padding: 8 }}
              >
                <Text>Click Memory Action</Text>
              </View>
              <Scroll
                testID="memory-scroll-list"
                style={{ flex: 1, minHeight: 0 }}
                onScroll={() => memoryScrollEvents.update((n) => n + 1)}
              >
                <View style={{ gap: 8, paddingBottom: 24 }}>
                  {Array.from({ length: 40 }, (_, idx) => (
                    <View testID={`memory-row-${idx}`} style={{ padding: 10 }}>
                      <Text>{`Memory entry #${idx + 1} — 持久记忆条目内容`}</Text>
                    </View>
                  ))}
                </View>
              </Scroll>
            </View>
          ) : (
            <View testID="tracked-hooks-slot" style={{ flex: 1, padding: 12 }}>
              <Text>Hooks Slot</Text>
            </View>
          )
        }
      />
    </View>
  );
}

mount(ChatPerfOptFixture);
