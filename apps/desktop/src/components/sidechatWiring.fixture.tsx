/**
 * Headless UI fixture for SideChat end-to-end wiring (`sidechatWiring.test.tsx`):
 * mounts the real `WorkbenchShell` with a deterministic in-memory `AnnaClient` and three
 * built-in test plugins (`anna.mathfield`, `anna.sketchfield`, `anna.readonly`), exposing
 * control buttons and telemetry hooks so tests can drive RightPane plugins, Composer sends,
 * live WS `chat.message` events, historical hydration, and locale switches without opening
 * any OS window.
 */
import { host, mount, signal, Text, View } from "nsh";
import { WorkbenchShell } from "../WorkbenchApp";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";
import type { PluginWindowBackend } from "../plugins/host/runtime";
import { definePlugin } from "../plugins/sdk/types";

const MATH_PLUGIN_ID = "anna.mathfield";
const SKETCH_PLUGIN_ID = "anna.sketchfield";
const READONLY_PLUGIN_ID = "anna.readonly";

export default function SidechatWiringFixture() {
  let serverListener: ((ev: unknown) => void) | undefined;
  let seq = 500;
  let failNextContext = false;

  const sentRpcs = signal<Array<{ method: string; params: Record<string, unknown> }>>([]);
  const mathActions = signal<Array<{ kind: string; payload?: unknown }>>([]);
  const sketchActions = signal<Array<{ kind: string; payload?: unknown }>>([]);
  const contextCaptureCount = signal(0);

  const mathPlugin = definePlugin({
    manifest: {
      hostApp: "anna",
      id: MATH_PLUGIN_ID,
      name: "MathField",
      nameI18n: { zh: "MathField", en: "MathField" },
      version: "1.0.0",
      protocol: 1,
      icon: { kind: "builtin", name: "widget" },
      description: "Interactive geometry canvas with SideChat anchor",
      capabilities: ["canvas", "storage", "bus", "sidechat", "window"],
      entry: { kind: "builtin" },
    },
    mount(pluginHost) {
      pluginHost.panel.setTitle("Triangle Canvas");
      return {
        Panel: () => (
          <View testID="fixture-mathfield-panel" style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <Text>MathField Panel</Text>
          </View>
        ),
        getSidechatContext: () => {
          contextCaptureCount.update((n) => n + 1);
          if (failNextContext) {
            failNextContext = false;
            throw new Error("simulated context failure");
          }
          return {
            title: "Triangle Canvas",
            summary: "Right triangle with vertices A(0,0), B(4,0), C(0,3).",
            selection: [{ id: "pt_A", kind: "point", label: "Point A (0, 0)" }],
            state: { points: [{ id: "pt_A", x: 0, y: 0 }] },
          };
        },
        applySidechatAction: (action) => {
          if (action.kind === "boom") {
            throw new Error("boom error");
          }
          if (action.kind === "unsupported") {
            return { ok: false, message: "unsupported action" };
          }
          mathActions.update((list) => [...list, { kind: action.kind, payload: action.payload }]);
          host.post("anna.rpc", {
            method: "__sidechat.action",
            params: { pluginId: MATH_PLUGIN_ID, kind: action.kind, payload: action.payload },
          });
          return { ok: true, changedIds: [action.id] };
        },
      };
    },
  });

  const sketchPlugin = definePlugin({
    manifest: {
      hostApp: "anna",
      id: SKETCH_PLUGIN_ID,
      name: "SketchField",
      nameI18n: { zh: "SketchField", en: "SketchField" },
      version: "1.0.0",
      protocol: 1,
      icon: { kind: "builtin", name: "widget" },
      description: "Freeform vector sketch plugin with SideChat anchor",
      capabilities: ["canvas", "storage", "bus", "sidechat", "window"],
      entry: { kind: "builtin" },
    },
    mount() {
      return {
        Panel: () => (
          <View testID="fixture-sketchfield-panel" style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <Text>SketchField Panel</Text>
          </View>
        ),
        getSidechatContext: () => ({
          title: "SketchField",
          summary: "System architecture diagram with 2 nodes.",
          selection: [],
          state: { nodes: 2 },
        }),
        applySidechatAction: (action) => {
          sketchActions.update((list) => [...list, { kind: action.kind, payload: action.payload }]);
          host.post("anna.rpc", {
            method: "__sidechat.action",
            params: { pluginId: SKETCH_PLUGIN_ID, kind: action.kind, payload: action.payload },
          });
          return { ok: true, changedIds: [action.id] };
        },
      };
    },
  });

  const readonlyPlugin = definePlugin({
    manifest: {
      hostApp: "anna",
      id: READONLY_PLUGIN_ID,
      name: "ReadOnlyView",
      nameI18n: { zh: "ReadOnlyView", en: "ReadOnlyView" },
      version: "1.0.0",
      protocol: 1,
      icon: { kind: "builtin", name: "file" },
      description: "Plain plugin without sidechat capability",
      capabilities: ["canvas"],
      entry: { kind: "builtin" },
    },
    mount() {
      return {
        Panel: () => (
          <View testID="fixture-readonly-panel" style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <Text>ReadOnly Panel</Text>
          </View>
        ),
      };
    },
  });

  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:49999/ws",
    getRuntimeInfo: () => null,
    async connect(onStateChange, onServerEvent) {
      serverListener = onServerEvent;
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc(method, params) {
      const rec = { method, params: (params ?? {}) as Record<string, unknown> };
      sentRpcs.update((list) => [...list, rec]);
      host.post("anna.rpc", rec);
      return true;
    },
    async callRpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      const rec = { method, params: (params ?? {}) as Record<string, unknown> };
      sentRpcs.update((list) => [...list, rec]);
      host.post("anna.rpc", rec);
      if (method === "system.hello") {
        return {
          daemonVersion: "2.0.0",
          pid: 1,
          port: 49999,
          instanceId: "inst-sidechat",
          currentSeqId: 100,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "antigravity", globalMemoryVersion: 1 },
            recentAnnaMessages: [
              {
                id: "hist-msg-1",
                seqId: 10,
                channel: "anna",
                senderKind: "anna",
                senderName: "ANNA",
                contentMd: [
                  "历史回复：之前已经画过初始点。",
                  "",
                  "```anna-sidechat-action",
                  JSON.stringify({
                    pluginId: MATH_PLUGIN_ID,
                    action: "add-point",
                    payload: { x: 99, y: 99, label: "HIST" },
                  }),
                  "```",
                ].join("\n"),
                createdAt: Date.now() - 60_000,
              },
            ],
            projects: [
              {
                id: "proj-math",
                name: "Geometry Lab",
                handle: "geo",
                rootPath: "E:/Geo",
                orchestratorCli: "antigravity",
                subAgents: [],
              },
            ],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
          },
        } as T;
      }
      if (method === "chat.send") {
        return { turnId: "turn-sidechat-1" } as T;
      }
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

  const mockWindowBackend: PluginWindowBackend = {
    available: () => true,
    open() {},
    focus() {},
    close() {},
  };

  const store = createAnnaStore({ demoMode: false, client: fakeClient });
  store.setLocale("zh");
  void store.connectDaemon();

  const emitLiveAssistantMessage = (id: string, content: string) => {
    seq += 1;
    serverListener?.({
      seqId: seq,
      transient: false,
      ts: Date.now(),
      type: "chat.message",
      payload: {
        message: {
          id,
          seqId: seq,
          channel: "anna",
          senderKind: "anna",
          senderName: "ANNA",
          contentMd: content,
          createdAt: Date.now(),
        },
      },
    });
  };

  return (
    <View style={{ flex: 1, flexDirection: "column" }}>
      <View style={{ flex: 1, minHeight: 0 }}>
        <WorkbenchShell
          store={store}
          skipAutoConnect
          bootFadeDurationMs={0}
          pluginBuiltins={[mathPlugin, sketchPlugin, readonlyPlugin]}
          pluginWindowBackend={mockWindowBackend}
        />
      </View>

      {/* Compact headless control & telemetry bar */}
      <View
        testID="sidechat-fixture-controls"
        style={{
          height: 28,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 8,
          backgroundColor: "#2E3440",
        }}
      >
        <View role="button" testID="fix-open-math" onPress={() => store.openPluginView(MATH_PLUGIN_ID)}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>Math</Text>
        </View>
        <View role="button" testID="fix-open-sketch" onPress={() => store.openPluginView(SKETCH_PLUGIN_ID)}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>Sketch</Text>
        </View>
        <View role="button" testID="fix-open-readonly" onPress={() => store.openPluginView(READONLY_PLUGIN_ID)}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>ReadOnly</Text>
        </View>
        <View role="button" testID="fix-right-overview" onPress={() => store.rightView.set({ kind: "overview" })}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>Overview</Text>
        </View>
        <View role="button" testID="fix-close-right" onPress={() => store.rightPaneOpen.set(false)}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>CloseRight</Text>
        </View>
        <View role="button" testID="fix-fail-next-ctx" onPress={() => { failNextContext = true; }}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>FailCtx</Text>
        </View>
        <View
          role="button"
          testID="fix-emit-live-ok"
          onPress={() =>
            emitLiveAssistantMessage(
              "live-msg-1",
              [
                "已在画布中添加点 D 和线段 AD。",
                "",
                "```anna-sidechat-action",
                JSON.stringify({
                  pluginId: MATH_PLUGIN_ID,
                  action: "add-point",
                  payload: { x: 2, y: 2, label: "D" },
                }),
                "```",
                "",
                "```anna-sidechat-action",
                JSON.stringify({
                  pluginId: MATH_PLUGIN_ID,
                  action: "add-segment",
                  payload: { from: "pt_A", to: "pt_D" },
                }),
                "```",
              ].join("\n"),
            )
          }
        >
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>EmitOk</Text>
        </View>
        <View
          role="button"
          testID="fix-emit-live-unmounted"
          onPress={() =>
            emitLiveAssistantMessage(
              "live-msg-unmounted",
              [
                "尝试驱动未挂载插件。",
                "",
                "```anna-sidechat-action",
                JSON.stringify({
                  pluginId: "anna.ghost",
                  action: "draw",
                  payload: { v: 1 },
                }),
                "```",
              ].join("\n"),
            )
          }
        >
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>EmitGhost</Text>
        </View>
        <View
          role="button"
          testID="fix-emit-live-partial"
          onPress={() =>
            emitLiveAssistantMessage(
              "live-msg-partial",
              [
                "部分指令演示。",
                "",
                "```anna-sidechat-action",
                JSON.stringify([
                  { pluginId: MATH_PLUGIN_ID, action: "add-point", payload: { x: 5, y: 1 } },
                  { pluginId: MATH_PLUGIN_ID, action: "boom", payload: {} },
                ]),
                "```",
              ].join("\n"),
            )
          }
        >
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>EmitPartial</Text>
        </View>
        <View role="button" testID="fix-locale-en" onPress={() => store.setLocale("en")}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>EN</Text>
        </View>
        <View role="button" testID="fix-locale-zh" onPress={() => store.setLocale("zh")}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>ZH</Text>
        </View>
        <View role="button" testID="fix-tab-memory" onPress={() => store.centerTab.set("memory")}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>Mem</Text>
        </View>
        <View role="button" testID="fix-tab-chat" onPress={() => store.centerTab.set("chat")}>
          <Text style={{ fontSize: 10, color: "#ECEFF4" }}>Chat</Text>
        </View>
        <Text testID="fix-math-action-count" accessibilityLabel={String(mathActions().length)} style={{ fontSize: 10, color: "#A3BE8C" }}>
          {`math:${mathActions().length}`}
        </Text>
        <Text testID="fix-ctx-count" accessibilityLabel={String(contextCaptureCount())} style={{ fontSize: 10, color: "#88C0D0" }}>
          {`ctx:${contextCaptureCount()}`}
        </Text>
        <Text testID="fix-chat-send-count" accessibilityLabel={String(sentRpcs().filter((r) => r.method === "chat.send").length)} style={{ fontSize: 10, color: "#EBCB8B" }}>
          {`sends:${sentRpcs().filter((r) => r.method === "chat.send").length}`}
        </Text>
      </View>
    </View>
  );
}

mount(SidechatWiringFixture);
