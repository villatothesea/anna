import { expect, open, test } from "nsh/test";
import { signal } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";
import { t } from "../i18n";
import {
  createMemoryHostServices,
  createSidechatController,
  PluginPreferences,
  PluginRegistry,
  PluginRuntime,
  resolveSidechatInstanceKey,
} from "../plugins/host";
import { definePlugin } from "../plugins/sdk/types";
import { NORD_DARK } from "../theme/nord";

const TELEMETRY_HOST = {
  host: {
    params: {},
    handlers: {
      "anna.rpc": null,
    },
  },
} as const;

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
}

function getChatSends(app: Awaited<ReturnType<typeof open>>): Array<Record<string, unknown>> {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> })
    .filter((d) => d.method === "chat.send")
    .map((d) => d.params);
}

function getRecordedActions(
  app: Awaited<ReturnType<typeof open>>,
): Array<{ pluginId: string; kind: string; payload?: unknown }> {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: { pluginId: string; kind: string; payload?: unknown } })
    .filter((d) => d.method === "__sidechat.action")
    .map((d) => d.params);
}

test("SideChat E2E UI: Composer capsule visibility, toggle persistence, sendChat sidechatContext passthrough & failure fallback", async () => {
  const app = await open("./sidechatWiring.fixture.tsx", {
    width: 1280,
    height: 840,
    platform: "windows",
    ...TELEMETRY_HOST,
  });

  // 1. Historical snapshot message must NOT execute old sidechat actions and must strip raw fence block
  await waitFor(() => app.layout("id:chat-msg-md-hist-msg-1") !== null);
  expect(getRecordedActions(app).length).toBe(0);
  expect(app.texts().join("\n")).toContain("历史回复：之前已经画过初始点。");
  expect(app.texts().join("\n")).not.toContain("anna-sidechat-action");
  expect(app.texts().join("\n")).not.toContain('"HIST"');

  // 2. RightPane on overview (no plugin) -> capsule & trigger button both hidden
  expect(app.layout("id:composer-sidechat-capsule")).toBeNull();
  expect(app.layout("id:composer-sidechat-trigger-btn")).toBeNull();

  // 3. Opening a plugin WITHOUT sidechat capability -> capsule & trigger stay hidden
  await app.press("id:fix-open-readonly");
  await waitFor(() => app.layout("id:fixture-readonly-panel") !== null);
  expect(app.layout("id:composer-sidechat-capsule")).toBeNull();
  expect(app.layout("id:composer-sidechat-trigger-btn")).toBeNull();

  // 4. Opening MathField (sidechat-capable) -> capsule MUST NOT auto-pop; trigger button appears on demand
  await app.press("id:fix-open-math");
  await waitFor(() => app.layout("id:fixture-mathfield-panel") !== null);
  await waitFor(() => app.layout("id:composer-sidechat-trigger-btn") !== null);
  expect(app.layout("id:composer-sidechat-capsule")).toBeNull();

  // Sending without clicking trigger sends NO sidechatContext
  await app.type("id:chat-composer-input", "仅打开插件不附带上下文");
  await app.press("id:chat-send-btn");
  await waitFor(() => getChatSends(app).length === 1);
  expect(getChatSends(app)[0]!.sidechatContext).toBeUndefined();

  // Clicking the Composer trigger attaches MathField on demand -> capsule appears in Attached state
  await app.press("id:composer-sidechat-trigger-btn");
  await waitFor(() => app.layout("id:composer-sidechat-capsule") !== null);
  const labelBefore = app.texts().join("\n");
  expect(labelBefore).toContain("插件上下文 · MathField");
  expect(labelBefore).toContain("已附带");

  // Send message while attached -> chat.send carries live sidechatContext
  await app.type("id:chat-composer-input", "画出三角形 ABC");
  await app.press("id:chat-send-btn");
  await waitFor(() => getChatSends(app).length === 2);

  const attachedSend = getChatSends(app)[1]!;
  expect(attachedSend.text).toBe("画出三角形 ABC");
  const firstCtx = attachedSend.sidechatContext as Record<string, unknown> | undefined;
  expect(firstCtx).toBeDefined();
  expect(firstCtx?.pluginId).toBe("anna.mathfield");
  expect(firstCtx?.title).toBe("Triangle Canvas");
  expect(String(firstCtx?.summary)).toContain("Right triangle");

  // 5. Click capsule to pause -> state flips to 暂不附带 & intent persists across sends
  await app.press("id:composer-sidechat-capsule");
  expect(app.texts().join("\n")).toContain("暂不附带");

  await app.type("id:chat-composer-input", "普通消息不附带");
  await app.press("id:chat-send-btn");
  await waitFor(() => getChatSends(app).length === 3);
  expect(getChatSends(app)[2]!.sidechatContext).toBeUndefined();

  await app.type("id:chat-composer-input", "第二条依然不附带");
  await app.press("id:chat-send-btn");
  await waitFor(() => getChatSends(app).length === 4);
  expect(getChatSends(app)[3]!.sidechatContext).toBeUndefined();

  // 6. Switching to a DIFFERENT sidechat plugin (SketchField) clears stale attachment & NEVER auto-pops
  await app.press("id:fix-open-sketch");
  await waitFor(() => app.layout("id:fixture-sketchfield-panel") !== null);
  await waitFor(() => app.layout("id:composer-sidechat-capsule") === null);
  expect(app.layout("id:composer-sidechat-capsule")).toBeNull();
  expect(app.layout("id:composer-sidechat-trigger-btn")).not.toBeNull();

  // Explicitly clicking trigger attaches SketchField
  await app.press("id:composer-sidechat-trigger-btn");
  await waitFor(() => app.texts().join("\n").includes("插件上下文 · SketchField"));
  expect(app.texts().join("\n")).toContain("已附带");

  await app.type("id:chat-composer-input", "补充架构连线");
  await app.press("id:chat-send-btn");
  await waitFor(() => getChatSends(app).length === 5);
  const sketchCtx = getChatSends(app)[4]!.sidechatContext as Record<string, unknown> | undefined;
  expect(sketchCtx?.pluginId).toBe("anna.sketchfield");
  expect(String(sketchCtx?.summary)).toContain("architecture diagram");

  // 7. Clicking × (composer-sidechat-capsule-clear) dismisses capsule immediately & detaches context
  expect(app.layout("id:composer-sidechat-capsule-clear")).not.toBeNull();
  await app.press("id:composer-sidechat-capsule-clear");
  await waitFor(() => app.layout("id:composer-sidechat-capsule") === null);
  expect(app.layout("id:composer-sidechat-capsule")).toBeNull();
  expect(app.layout("id:composer-sidechat-capsule-clear")).toBeNull();

  await app.type("id:chat-composer-input", "关闭胶囊后发消息不注入上下文");
  await app.press("id:chat-send-btn");
  await waitFor(() => getChatSends(app).length === 6);
  expect(getChatSends(app)[5]!.sidechatContext).toBeUndefined();

  // 8. Switching back to MathField or closing & reopening RightPane MUST NEVER auto-pop capsule
  await app.press("id:fix-open-math");
  await waitFor(() => app.layout("id:fixture-mathfield-panel") !== null);
  expect(app.layout("id:composer-sidechat-capsule")).toBeNull();

  // 9. Detaching MathField to an independent window & leaving RightPane still keeps trigger reachable (no auto-pop)
  await waitFor(() => app.layout("id:right-plugin-window-btn") !== null);
  await app.press("id:right-plugin-window-btn");
  await waitFor(() => app.layout("id:plugin-window-placeholder-anna.mathfield") !== null);
  await app.press("id:fix-right-overview");
  await waitFor(() => app.layout("id:composer-sidechat-trigger-btn") !== null);
  expect(app.layout("id:composer-sidechat-capsule")).toBeNull();

  // Clicking trigger attaches the open independent window plugin on demand
  await app.press("id:composer-sidechat-trigger-btn");
  await waitFor(() => app.layout("id:composer-sidechat-capsule") !== null);
  expect(app.texts().join("\n")).toContain("插件上下文 · MathField");

  // Clicking trigger again toggles off attachment (single reachable plugin)
  await app.press("id:composer-sidechat-trigger-btn");
  await waitFor(() => app.layout("id:composer-sidechat-capsule") === null);

  // 10. Multi-plugin picker: MathField open in independent window + SketchField docked in RightPane
  await app.press("id:fix-open-sketch");
  await waitFor(() => app.layout("id:fixture-sketchfield-panel") !== null);
  expect(app.layout("id:composer-sidechat-capsule")).toBeNull();
  await app.press("id:composer-sidechat-trigger-btn");
  await waitFor(() => app.layout("id:composer-sidechat-picker") !== null);
  expect(app.layout("id:composer-sidechat-pick-anna.sketchfield")).not.toBeNull();
  expect(app.layout("id:composer-sidechat-pick-anna.mathfield")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("独立窗口");
  await app.press("id:composer-sidechat-pick-anna.mathfield");
  await waitFor(() => app.layout("id:composer-sidechat-capsule") !== null);
  expect(app.texts().join("\n")).toContain("插件上下文 · MathField");

  // 11. Context capture failure degrades gracefully without blocking message send
  await app.press("id:fix-fail-next-ctx");
  await app.type("id:chat-composer-input", "上下文报错也要照常发送");
  await app.press("id:chat-send-btn");
  await waitFor(() => getChatSends(app).length === 7);
  expect(getChatSends(app)[6]!.text).toBe("上下文报错也要照常发送");
  expect(getChatSends(app)[6]!.sidechatContext).toBeUndefined();

  // 12. Dock MathField back & close RightPane -> capsule disappears and reopening never auto-pops
  await app.press("id:fix-open-math");
  await waitFor(() => app.layout("id:plugin-window-dock-btn") !== null);
  await app.press("id:plugin-window-dock-btn");
  await waitFor(() => app.layout("id:fixture-mathfield-panel") !== null);
  await app.press("id:fix-close-right");
  await waitFor(() => app.layout("id:composer-sidechat-capsule") === null);
  await app.press("id:fix-open-math");
  await waitFor(() => app.layout("id:fixture-mathfield-panel") !== null);
  expect(app.layout("id:composer-sidechat-capsule")).toBeNull();
});

test("SideChat E2E UI: live assistant writeback idempotency, bubble fence stripping, graceful errors & bilingual i18n", async () => {
  const app = await open("./sidechatWiring.fixture.tsx", {
    width: 1280,
    height: 840,
    platform: "windows",
    ...TELEMETRY_HOST,
  });

  // Mount MathField first and explicitly attach capsule so bilingual capsule & writeback assertions run
  await app.press("id:fix-open-math");
  await waitFor(() => app.layout("id:composer-sidechat-trigger-btn") !== null);
  await app.press("id:composer-sidechat-trigger-btn");
  await waitFor(() => app.layout("id:composer-sidechat-capsule") !== null);

  // 1. Emit live assistant reply containing 2 sidechat actions
  await app.press("id:fix-emit-live-ok");
  await waitFor(() => getRecordedActions(app).length === 2);
  await waitFor(() => app.layout("id:chat-msg-sidechat-status-live-msg-1") !== null);

  const actions = getRecordedActions(app);
  expect(actions.map((a) => a.kind)).toEqual(["add-point", "add-segment"]);
  expect(actions[0]!.payload).toEqual({ x: 2, y: 2, label: "D" });

  // Bubble displays clean prose without raw JSON fence, plus restrained single-line writeback status
  const screenTextZh = app.texts().join("\n");
  expect(screenTextZh).toContain("已在画布中添加点 D 和线段 AD。");
  expect(screenTextZh).not.toContain("anna-sidechat-action");
  expect(screenTextZh).not.toContain('"add-segment"');
  expect(screenTextZh).toContain("已回写插件 · MathField（2 项）");

  // 2. Re-emitting the exact same messageId AND cycling tabs/re-renders must NEVER re-execute actions
  await app.press("id:fix-emit-live-ok");
  await app.press("id:fix-tab-memory");
  await app.press("id:fix-tab-chat");
  await new Promise((r) => setTimeout(r, 40));
  expect(getRecordedActions(app).length).toBe(2);

  // 3. Unmounted plugin writeback degrades gracefully without throwing and displays restrained status
  await app.press("id:fix-emit-live-unmounted");
  await waitFor(() => app.layout("id:chat-msg-sidechat-status-live-msg-unmounted") !== null);
  const unmountedText = app.texts().join("\n");
  expect(unmountedText).toContain("尝试驱动未挂载插件。");
  expect(unmountedText).not.toContain('"anna.ghost"');
  expect(unmountedText).toContain("插件回写未生效 · anna.ghost（插件未挂载）");

  // 4. Partial failure (1 ok + 1 throwing action) applies valid action, catches throw, reports 1/2
  await app.press("id:fix-emit-live-partial");
  await waitFor(() => app.layout("id:chat-msg-sidechat-status-live-msg-partial") !== null);
  expect(getRecordedActions(app).length).toBe(3);
  expect(app.texts().join("\n")).toContain("已部分回写插件 · MathField（成功 1/2 项）");

  // 5. Switching to English updates both capsule and bubble writeback status live
  await app.press("id:fix-locale-en");
  await waitFor(() => app.texts().join("\n").includes("SideChat · MathField"));
  const screenTextEn = app.texts().join("\n");
  expect(screenTextEn).toContain("Attached");
  expect(screenTextEn).toContain("Applied to MathField (2)");
  expect(screenTextEn).toContain("Plugin writeback skipped · anna.ghost (plugin not mounted)");
  expect(screenTextEn).toContain("Partially applied to MathField (1/2)");
});

test("SideChat runtime & controller unit checks: bare pluginId resolution, chat.history non-trigger & i18n completeness", async () => {
  const services = createMemoryHostServices();
  const registry = new PluginRegistry();
  const prefs = new PluginPreferences(services.kv);
  const received: string[] = [];

  const demoPlugin = definePlugin({
    manifest: {
      hostApp: "anna",
      id: "acme.calc",
      name: "CalcBoard",
      version: "1.0.0",
      protocol: 1,
      icon: { kind: "builtin", name: "widget" },
      description: "Calculator board",
      capabilities: ["sidechat"],
      entry: { kind: "builtin" },
    },
    mount() {
      return {
        Panel: () => null as never,
        getSidechatContext: () => ({
          title: "CalcBoard",
          summary: "Current expression: x^2 + 1",
          selection: [],
        }),
        applySidechatAction: (action) => {
          received.push(`${action.kind}:${action.id}`);
          return { ok: true };
        },
      };
    },
  });
  registry.registerBuiltin(demoPlugin);

  const runtime = new PluginRuntime({
    registry,
    services,
    prefs,
    palette: () => NORD_DARK,
    fontSizeDelta: () => 0,
    locale: () => "zh",
    persistDebounceMs: 0,
  });

  const li = await runtime.open("acme.calc", "ws-1");
  expect(resolveSidechatInstanceKey(runtime, "acme.calc", "ws-1")).toBe(li.key);
  expect(resolveSidechatInstanceKey(runtime, "acme.missing", "ws-1")).toBeNull();

  // Bare pluginId works on runtime.getSidechatContext & runtime.applySidechatAction
  const ctx = await runtime.getSidechatContext("acme.calc");
  expect(ctx.pluginId).toBe("acme.calc");
  const applyRes = await runtime.applySidechatAction("acme.calc", {
    id: "act-bare-1",
    kind: "set-expr",
    payload: { expr: "2x" },
  });
  expect(applyRes.ok).toBe(true);
  expect(received).toEqual(["set-expr:act-bare-1"]);

  // Loading older messages via chat.history NEVER fires subscribeLiveAssistantMessages / applySidechatAction
  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:49998/ws",
    getRuntimeInfo: () => null,
    async connect(onStateChange) {
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc: () => true,
    async callRpc<T = unknown>(method: string): Promise<T> {
      if (method === "system.hello") {
        return {
          daemonVersion: "2.0.0",
          pid: 1,
          port: 49998,
          instanceId: "inst-hist",
          currentSeqId: 50,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "antigravity", globalMemoryVersion: 1 },
            recentAnnaMessages: [
              {
                id: "m-recent",
                seqId: 20,
                channel: "anna",
                senderKind: "anna",
                senderName: "ANNA",
                contentMd: "hello",
                createdAt: 2000,
              },
            ],
            projects: [],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
          },
        } as T;
      }
      if (method === "chat.history") {
        return {
          messages: [
            {
              id: "m-old-history",
              seqId: 5,
              channel: "anna",
              senderKind: "anna",
              senderName: "ANNA",
              contentMd: '旧记录\n```anna-sidechat-action\n{"pluginId":"acme.calc","action":"old-action"}\n```',
              createdAt: 1000,
            },
          ],
          hasMore: false,
        } as T;
      }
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
  const loc = signal<"zh" | "en">("zh");
  const ctrl = createSidechatController({ store, runtime, locale: loc });
  await store.connectDaemon();
  await store.loadActiveChatOlderHistory();
  expect(received).toEqual(["set-expr:act-bare-1"]);
  expect(ctrl.getWritebackRecord("m-old-history")).toBeNull();
  ctrl.dispose();

  // Bilingual i18n spot checks
  expect(t("zh", "sidechat.capsuleLabel", { name: "MathField" })).toBe("插件上下文 · MathField");
  expect(t("en", "sidechat.capsuleLabel", { name: "MathField" })).toBe("SideChat · MathField");
  expect(t("zh", "sidechat.capsuleClearA11y", { name: "MathField" })).toContain("MathField");
  expect(t("en", "sidechat.capsuleClearA11y", { name: "MathField" })).toContain("MathField");
  expect(t("zh", "sidechat.triggerAttachA11y", { name: "MathField" })).toContain("MathField");
  expect(t("en", "sidechat.triggerAttachA11y", { name: "MathField" })).toContain("MathField");
  expect(t("zh", "sidechat.triggerPickA11y", { count: 2 })).toContain("2");
  expect(t("en", "sidechat.triggerPickA11y", { count: 2 })).toContain("2");
  expect(t("zh", "sidechat.surfaceWindow")).toBe("独立窗口");
  expect(t("en", "sidechat.surfaceWindow")).toBe("Window");
  expect(t("zh", "sidechat.writebackApplied", { plugins: "MathField", count: 2 })).toBe(
    "已回写插件 · MathField（2 项）",
  );
  expect(t("en", "sidechat.writebackApplied", { plugins: "MathField", count: 2 })).toBe(
    "Applied to MathField (2)",
  );

  // Unit checks for opt-in attachment (default null), independent window discovery, dismiss(), and stale prune
  const secondPlugin = definePlugin({
    manifest: {
      hostApp: "anna",
      id: "acme.notes",
      name: "NotesBoard",
      version: "1.0.0",
      protocol: 1,
      icon: { kind: "builtin", name: "widget" },
      description: "Notes board",
      capabilities: ["sidechat", "window"],
      entry: { kind: "builtin" },
    },
    mount() {
      return {
        Panel: () => null as never,
        getSidechatContext: () => ({
          title: "NotesBoard",
          summary: "Draft notes",
          selection: [],
        }),
      };
    },
  });
  registry.registerBuiltin(secondPlugin);

  runtime.setWindowBackend({
    available: () => true,
    open() {},
    focus() {},
    close() {},
  });

  const activePluginId = signal<string | null>("acme.calc");
  const rightPaneMode = signal<string>("plugin");
  const mockStoreWithMode = {
    activePluginId,
    activeProjectId: signal<string>("ws-1"),
    talkLevel: signal<"global" | "agent">("global"),
    activeAgent: () => ({ id: "anna" }) as ReturnType<typeof store.activeAgent>,
    rightPaneMode,
    subscribeLiveAssistantMessages: () => () => {},
  };
  const modeCtrl = createSidechatController({ store: mockStoreWithMode, runtime, locale: loc });

  // Default state: plugin is reachable in availableAnchors, but activeAnchor & attachedPluginId are null (never auto-pops)
  expect(modeCtrl.availableAnchors().map((a) => a.pluginId)).toEqual(["acme.calc"]);
  expect(modeCtrl.attachedPluginId()).toBeNull();
  expect(modeCtrl.activeAnchor()).toBeNull();
  expect(modeCtrl.attached()).toBe(false);
  expect(await modeCtrl.captureActiveContext()).toBeUndefined();

  // Explicit opt-in attaches the plugin
  expect(modeCtrl.attachPlugin()).toBe(true);
  expect(modeCtrl.attachedPluginId()).toBe("acme.calc");
  expect(modeCtrl.activeAnchor()?.pluginId).toBe("acme.calc");
  expect(modeCtrl.attached()).toBe(true);

  // Leaving plugin mode clears reachable anchor and prunes explicit attachment so returning NEVER auto-pops
  rightPaneMode.set("overview");
  expect(modeCtrl.availableAnchors()).toEqual([]);
  expect(modeCtrl.activeAnchor()).toBeNull();
  expect(modeCtrl.attached()).toBe(false);

  rightPaneMode.set("plugin");
  expect(modeCtrl.availableAnchors().map((a) => a.pluginId)).toEqual(["acme.calc"]);
  expect(modeCtrl.activeAnchor()).toBeNull();
  expect(modeCtrl.attached()).toBe(false);

  // Explicit attach then dismiss clears activeAnchor and skips capture
  expect(modeCtrl.attachPlugin("acme.calc")).toBe(true);
  expect(modeCtrl.activeAnchor()?.pluginId).toBe("acme.calc");
  modeCtrl.dismiss();
  expect(modeCtrl.dismissed()).toBe(true);
  expect(modeCtrl.activeAnchor()).toBeNull();
  expect(modeCtrl.attached()).toBe(false);
  expect(await modeCtrl.captureActiveContext()).toBeUndefined();

  // Independent window plugin is discoverable even when RightPane is NOT in plugin mode, still never auto-pops
  rightPaneMode.set("overview");
  const notesInst = await runtime.open("acme.notes", "ws-1");
  expect(runtime.setWindowMode(notesInst.key, "window", { byHost: true })).toBe(true);
  expect(modeCtrl.availableAnchors().map((a) => a.pluginId)).toEqual(["acme.notes"]);
  expect(modeCtrl.availableAnchors()[0]!.windowMode).toBe("window");
  expect(modeCtrl.activeAnchor()).toBeNull();

  // Opt-in attach works for the independent window plugin; closing window prunes it so reopening never auto-pops
  expect(modeCtrl.togglePluginAttachment("acme.notes")).toBe(true);
  expect(modeCtrl.activeAnchor()?.pluginId).toBe("acme.notes");
  expect(modeCtrl.activeAnchor()?.windowMode).toBe("window");
  expect((await modeCtrl.captureActiveContext())?.pluginId).toBe("acme.notes");

  runtime.notifyWindowClosed(notesInst.key);
  expect(modeCtrl.availableAnchors()).toEqual([]);
  expect(modeCtrl.activeAnchor()).toBeNull();
  expect(runtime.setWindowMode(notesInst.key, "window", { byHost: true })).toBe(true);
  expect(modeCtrl.availableAnchors().map((a) => a.pluginId)).toEqual(["acme.notes"]);
  expect(modeCtrl.activeAnchor()).toBeNull();
  modeCtrl.dispose();

  // Minimal mock without rightPaneMode continues to expose availableAnchors and opt-in attach cleanly
  activePluginId.set("acme.notes");
  const minimalCtrl = createSidechatController({
    store: {
      activePluginId,
      activeProjectId: signal<string>("ws-1"),
      talkLevel: signal<"global" | "agent">("global"),
      activeAgent: () => ({ id: "anna" }) as ReturnType<typeof store.activeAgent>,
      subscribeLiveAssistantMessages: () => () => {},
    },
    runtime,
    locale: loc,
  });
  expect(minimalCtrl.activeAnchor()).toBeNull();
  expect(minimalCtrl.attachPlugin()).toBe(true);
  expect(minimalCtrl.activeAnchor()?.pluginId).toBe("acme.notes");
  minimalCtrl.dispose();

  await runtime.closeAll();
});
