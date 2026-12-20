import { expect, open, test } from "nsh/test";
import {
  decodePtyFrame,
  encodePtyFrame,
  PTY_FRAME_TYPE,
} from "../../../../packages/shared/src/terminal-frame";
import { createAnnaClient, createAnnaStore } from "../client/annaClient";
import { getStructuredLogColumns } from "./TerminalView";

test("getStructuredLogColumns allocates single-line widths and scales with font size", () => {
  const base = getStructuredLogColumns(12);
  const medium = getStructuredLogColumns(14);
  const large = getStructuredLogColumns(20);

  // 8-char HH:MM:SS and 6-char [WARN]/[TOOL]/[USER] fit on one line at 12px mono
  expect(base.timeWidth).toBeGreaterThanOrEqual(68);
  expect(base.tagWidth).toBeGreaterThanOrEqual(54);

  // Scales monotonically with user font-size delta
  expect(medium.timeWidth).toBeGreaterThan(base.timeWidth);
  expect(medium.tagWidth).toBeGreaterThan(base.tagWidth);
  expect(large.timeWidth).toBeGreaterThan(medium.timeWidth);
  expect(large.tagWidth).toBeGreaterThan(medium.tagWidth);
});

test("Structured stream timestamps and tags stay single-line and aligned without wrapping", async () => {
  const inspectAt = async (width: number, height: number) => {
    const app = await open("../../App.demo.tsx", {
      width,
      height,
      platform: "windows",
    });

    await app.press("id:stage-tab-terminal");
    expect(app.layout("id:term-mode-structured")).not.toBeNull();

    const row1 = app.layout("id:term-log-row-l-1");
    const ts1 = app.layout("id:term-log-ts-l-1");
    const tag1 = app.layout("id:term-log-tag-l-1");
    const msg1 = app.layout("id:term-log-msg-l-1");

    const ts4 = app.layout("id:term-log-ts-l-4");
    const tag4 = app.layout("id:term-log-tag-l-4");
    const msg4 = app.layout("id:term-log-msg-l-4");

    expect(row1 && ts1 && tag1 && msg1).toBeTruthy();
    expect(ts4 && tag4 && msg4).toBeTruthy();

    const cols = getStructuredLogColumns(12);

    // Non-shrinking fixed column widths
    expect(Math.round(ts1!.width)).toBe(cols.timeWidth);
    expect(Math.round(tag1!.width)).toBe(cols.tagWidth);
    expect(Math.round(ts4!.width)).toBe(cols.timeWidth);
    expect(Math.round(tag4!.width)).toBe(cols.tagWidth);

    // Strictly single-line (lineHeight 18; 2 wrapped lines would be ~36px)
    expect(ts1!.height).toBeLessThanOrEqual(22);
    expect(tag1!.height).toBeLessThanOrEqual(22);
    expect(ts4!.height).toBeLessThanOrEqual(22);
    expect(tag4!.height).toBeLessThanOrEqual(22);

    // Left-to-right non-overlapping order
    expect(ts1!.x + ts1!.width).toBeLessThanOrEqual(tag1!.x + 0.5);
    expect(tag1!.x + tag1!.width).toBeLessThanOrEqual(msg1!.x + 0.5);

    // Vertical column alignment across [ACP] and [WARN] rows
    expect(Math.abs(ts1!.x - ts4!.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(tag1!.x - tag4!.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(msg1!.x - msg4!.x)).toBeLessThanOrEqual(0.5);
  };

  await inspectAt(1440, 900);
  await inspectAt(1024, 768);
});

test("TerminalView seamlessly blends with CenterStage canvas, uses padding-free pill tabs, and shows clear empty & PTY standby states", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // 1. Switch to Terminal tab: root and toolbar blend seamlessly (transparent over bgBase, no bottom divider)
  await app.press("id:stage-tab-terminal");
  await app.wait(220);

  const rootStyle = app.viewStyle("id:terminal-view-root");
  const toolbarStyle = app.viewStyle("id:term-toolbar");
  const track = app.layout("id:term-mode-track");
  const structuredTab = app.layout("id:term-mode-structured");
  const ptyTab = app.layout("id:term-mode-pty");
  expect(rootStyle && toolbarStyle && track && structuredTab && ptyTab).toBeTruthy();

  if (rootStyle && toolbarStyle && structuredTab && ptyTab) {
    // Transparent fusion with CenterStage bgBase canvas (no painted bgTerm / bgHeader / bottom line)
    const isTransparent = (c: string | null | undefined) =>
      !c || c === "transparent" || c === "rgba(0, 0, 0, 0)" || c === "#00000000";
    expect(isTransparent(rootStyle.backgroundColor)).toBe(true);
    expect(isTransparent(toolbarStyle.backgroundColor)).toBe(true);
    // Chinese mode pill tabs satisfy >= 4 CJK chars + horizontal padding
    expect(structuredTab.width).toBeGreaterThanOrEqual(72);
    expect(ptyTab.width).toBeGreaterThanOrEqual(72);
  }

  // 2. PTY mode when not taken over shows clear standby prompt instead of fake static shell prompt
  await app.press("id:term-mode-pty");
  await app.wait(220);
  expect(app.layout("id:term-pty-standby")).not.toBeNull();
  expect(app.layout("id:native-pty-terminal")).toBeNull();
  expect(app.texts().join("\n")).toContain("尚未接管交互式 PTY 终端");
  expect(app.layout("id:term-pty-empty-takeover-btn")).not.toBeNull();

  // Clicking inline "一键接管 PTY" attaches live native PTY seamlessly on bgBase
  await app.press("id:term-pty-empty-takeover-btn");
  await app.wait(100);
  expect(app.layout("id:term-pty-standby")).toBeNull();
  expect(app.layout("id:native-pty-terminal")).not.toBeNull();
  const centerBg = app.viewStyle("id:center-stage-body")?.backgroundColor;
  const ptyBg = app.viewStyle("id:native-pty-terminal")?.backgroundColor;
  expect(ptyBg).toBe(centerBg);

  // Releasing takeover cleanly returns to standby guidance
  await app.press("id:term-takeover-btn");
  await app.wait(100);
  expect(app.layout("id:term-pty-standby")).not.toBeNull();
  expect(app.layout("id:native-pty-terminal")).toBeNull();

  // 3. Structured stream empty state when active worker has 0 logs
  await app.host.send("anna.event", {
    seqId: 99_100,
    transient: false,
    ts: Date.now(),
    type: "subagent.spawned",
    projectId: "proj-app-core",
    payload: {
      subAgent: {
        id: "sa-term-empty",
        projectId: "proj-app-core",
        code: "TERM-EMPTY",
        taskTitle: "Empty log terminal check",
        taskSpecMd: "Verify structured empty state",
        branch: "wt/term-empty",
        cliDriver: "claude",
        status: "idle",
      },
    },
  });
  await app.press("id:subagent-sa-term-empty");
  await app.press("id:term-mode-structured");
  await app.wait(220);
  expect(app.layout("id:term-structured-empty")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("暂无实时流输出");

  // 4. Live PTY stdout / replay delivery after takeover streams into native-pty-terminal
  await app.press("id:term-mode-pty");
  await app.wait(220);
  expect(app.layout("id:term-pty-standby")).not.toBeNull();
  await app.press("id:term-pty-empty-takeover-btn");
  await app.wait(80);
  expect(app.layout("id:native-pty-terminal")).not.toBeNull();

  await app.host.send("anna.event", {
    seqId: 99_101,
    transient: true,
    ts: Date.now(),
    type: "terminal.stdout",
    subAgentId: "sa-term-empty",
    payload: { subAgentId: "sa-term-empty", text: "PS E:\\demo> echo LIVE_PTY_STREAM_OK\r\nLIVE_PTY_STREAM_OK\r\n" },
  });
  await app.wait(80);
  expect(app.layout("id:native-pty-terminal")).not.toBeNull();
});

test("createAnnaClient decodes binary WebSocket PTY frames (0x01/0x03) and sends binary 0x02 STDIN", async () => {
  const g = globalThis as unknown as { WebSocket?: unknown };
  const origWs = g.WebSocket;
  const sentPayloads: unknown[] = [];
  interface MockPtyWsShape {
    readyState: number;
    binaryType: string;
    onopen: ((ev: Event) => void) | null;
    onmessage: ((ev: { data: unknown }) => void) | null;
    onerror: ((ev: unknown) => void) | null;
    onclose: ((ev: unknown) => void) | null;
    send: (d: unknown) => void;
    close: () => void;
  }
  const createdSockets: MockPtyWsShape[] = [];

  class MockPtyWebSocket implements MockPtyWsShape {
    static readonly OPEN = 1;
    readonly OPEN = 1;
    readyState = 1;
    binaryType = "blob";
    onopen: ((ev: Event) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    constructor(_url: string) {
      createdSockets.push(this);
      queueMicrotask(() => this.onopen?.({} as Event));
    }
    send(data: unknown) {
      sentPayloads.push(data);
    }
    close() {
      this.readyState = 3;
    }
  }

  g.WebSocket = MockPtyWebSocket;
  try {
    const client = createAnnaClient({ wsUrl: "ws://127.0.0.1:50119/ws", token: "tok" });
    const receivedEvents: Array<Record<string, unknown>> = [];
    const state = await client.connect(
      () => {},
      (ev) => receivedEvents.push(ev as Record<string, unknown>),
    );
    expect(state).toBe("connected");
    const activeMockWs = createdSockets[0];
    expect(activeMockWs).toBeDefined();
    expect(activeMockWs?.binaryType).toBe("arraybuffer");

    // 1. Daemon sends binary 0x03 REPLAY and 0x01 STDOUT ArrayBuffer frames
    const replayFrame = encodePtyFrame(PTY_FRAME_TYPE.REPLAY, "sa-live-1", "PS C:\\repo> ");
    const stdoutFrame = encodePtyFrame(PTY_FRAME_TYPE.STDOUT, "sa-live-1", "hello conpty\r\n");
    activeMockWs?.onmessage?.({ data: replayFrame.buffer.slice(replayFrame.byteOffset, replayFrame.byteOffset + replayFrame.byteLength) });
    activeMockWs?.onmessage?.({ data: stdoutFrame.buffer.slice(stdoutFrame.byteOffset, stdoutFrame.byteOffset + stdoutFrame.byteLength) });

    expect(receivedEvents).toHaveLength(2);
    expect(receivedEvents[0]?.type).toBe("terminal.replay");
    expect((receivedEvents[0]?.payload as { text?: string })?.text).toBe("PS C:\\repo> ");
    expect(receivedEvents[1]?.type).toBe("terminal.stdout");
    expect((receivedEvents[1]?.payload as { text?: string })?.text).toBe("hello conpty\r\n");

    // 2. Client sends binary 0x02 STDIN frame via sendBinary
    const stdinFrame = encodePtyFrame(PTY_FRAME_TYPE.STDIN, "sa-live-1", "dir\r\n");
    expect(client.sendBinary?.(stdinFrame)).toBe(true);
    expect(sentPayloads).toHaveLength(1);
    const decoded = decodePtyFrame(sentPayloads[0] as Uint8Array);
    expect(decoded.frameType).toBe(PTY_FRAME_TYPE.STDIN);
    expect(decoded.subAgentId).toBe("sa-live-1");

    client.disconnect();
  } finally {
    g.WebSocket = origWs;
  }
});

test("C-031/chk_51: live-mode toggleTakeover prevents attach/subagent.updated race, delivers binary echo, and surfaces explicit errors on failure or disconnect", async () => {
  const g = globalThis as unknown as { WebSocket?: unknown };
  const origWs = g.WebSocket;

  let failNextTakeover = false;
  let takeoverDelayMs = 40;
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const receivedBinaryStdin: Array<{ subAgentId: string; text: string }> = [];
  let activeMockWs: LiveMockWs | null = null;

  class LiveMockWs {
    static readonly OPEN = 1;
    readonly OPEN = 1;
    readyState = 1;
    binaryType = "blob";
    onopen: ((ev: Event) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    constructor(_url: string) {
      activeMockWs = this;
      queueMicrotask(() => this.onopen?.({} as Event));
    }
    send(raw: unknown) {
      if (typeof raw !== "string") {
        const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
        const frame = decodePtyFrame(bytes);
        if (frame.frameType === PTY_FRAME_TYPE.STDIN) {
          const text = new TextDecoder().decode(frame.payload);
          receivedBinaryStdin.push({ subAgentId: frame.subAgentId, text });
          // Echo back as 0x01 STDOUT binary frame!
          const echoFrame = encodePtyFrame(
            PTY_FRAME_TYPE.STDOUT,
            frame.subAgentId,
            `PS C:\\个人写作> ${text}ECHO_OK\r\n`,
          );
          queueMicrotask(() => {
            this.onmessage?.({
              data: echoFrame.buffer.slice(
                echoFrame.byteOffset,
                echoFrame.byteOffset + echoFrame.byteLength,
              ),
            });
          });
        }
        return;
      }
      const req = JSON.parse(raw) as { id?: number; method: string; params?: Record<string, unknown> };
      rpcCalls.push({ method: req.method, params: req.params ?? {} });

      if (req.method === "system.hello") {
        this.respond(req.id, {
          daemonVersion: "1.0.0",
          pid: 1234,
          port: 50120,
          currentSeqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            settings: {},
            projects: [
              {
                id: "proj-writing",
                name: "个人写作",
                rootPath: "D:\\个人写作",
                botKind: "daily",
                defaultCli: "claude",
                defaultModel: "claude-sonnet-4-6",
                subAgents: [
                  {
                    id: "sa-direct-1",
                    projectId: "proj-writing",
                    code: "临时",
                    taskTitle: "直连写作",
                    branch: "(direct)",
                    portOffset: 0,
                    isolationMode: "direct",
                    cliDriver: "claude",
                    modelId: "claude-sonnet-4-6",
                    status: "waiting",
                    takeoverActive: false,
                  },
                ],
              },
            ],
          },
        });
        return;
      }

      if (req.method === "terminal.attach") {
        // Simulate fast attach arriving BEFORE async terminal.takeover finishes
        this.respond(req.id, { attached: true, takeoverActive: false, structuredLogs: [] });
        return;
      }

      if (req.method === "terminal.takeover") {
        // Simulate intermediate subagent.updated from onInterruptTurn with takeoverActive: false
        this.emitEvent({
          seqId: 2,
          type: "subagent.updated",
          projectId: "proj-writing",
          subAgentId: "sa-direct-1",
          payload: {
            subAgent: {
              id: "sa-direct-1",
              projectId: "proj-writing",
              code: "临时",
              branch: "(direct)",
              isolationMode: "direct",
              status: "waiting",
              takeoverActive: false,
            },
          },
        });
        setTimeout(() => {
          if (failNextTakeover) {
            this.respondError(req.id, -32603, "PTY spawn failed: mock conpty error");
            return;
          }
          this.respond(req.id, {
            subAgent: {
              id: "sa-direct-1",
              projectId: "proj-writing",
              takeoverActive: true,
            },
          });
          const promptFrame = encodePtyFrame(
            PTY_FRAME_TYPE.STDOUT,
            "sa-direct-1",
            "PS D:\\个人写作> ",
          );
          this.onmessage?.({
            data: promptFrame.buffer.slice(
              promptFrame.byteOffset,
              promptFrame.byteOffset + promptFrame.byteLength,
            ),
          });
        }, takeoverDelayMs);
        return;
      }

      if (req.method === "terminal.release") {
        this.respond(req.id, {
          subAgent: { id: "sa-direct-1", projectId: "proj-writing", takeoverActive: false },
          humanDiffSummary: "无改动",
          newMemoryVersion: 1,
        });
        return;
      }

      this.respond(req.id, { ok: true });
    }
    respond(id: number | undefined, result: unknown) {
      if (typeof id !== "number") return;
      queueMicrotask(() => {
        this.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id, result }) });
      });
    }
    respondError(id: number | undefined, code: number, message: string) {
      if (typeof id !== "number") return;
      queueMicrotask(() => {
        this.onmessage?.({
          data: JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }),
        });
      });
    }
    emitEvent(ev: Record<string, unknown>) {
      queueMicrotask(() => {
        this.onmessage?.({
          data: JSON.stringify({ jsonrpc: "2.0", method: "anna.event", params: ev }),
        });
      });
    }
    close() {
      this.readyState = 3;
    }
  }

  g.WebSocket = LiveMockWs;
  const liveClient = createAnnaClient({
    wsUrl: "ws://127.0.0.1:50120/ws",
    token: "tok",
  });
  try {
    const store = createAnnaStore({
      demoMode: false,
      client: liveClient,
      reconnectBaseDelayMs: 60_000,
      bootProvidersMaxWaitMs: 0,
    });
    store.connectDaemon();

    // Wait for connected + hello hydrated
    for (let i = 0; i < 40; i++) {
      if (
        store.connectionState() === "connected" &&
        store.projects().some((p) => p.id === "proj-writing")
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(store.connectionState()).toBe("connected");
    store.activeProjectId.set("proj-writing");
    store.selectSubAgent("proj-writing", "sa-direct-1");

    // Register PTY listener and trigger takeover + simulate a racing attachTerminal
    let receivedPty = "";
    const unsub = store.registerPtyListener("proj-writing", "sa-direct-1", (chunk) => {
      receivedPty += chunk;
    });
    store.toggleTakeover("proj-writing", "sa-direct-1", 100, 24);
    store.attachTerminal("proj-writing", "sa-direct-1", 100, 24);

    // Wait for async takeover + initial prompt
    await new Promise((r) => setTimeout(r, 120));
    expect(store.activeAgent().takeover).toBe(true);
    expect(store.ptyErrorForAgent("sa-direct-1")).toBeNull();
    expect(receivedPty).toContain("PS D:\\个人写作>");

    // Send input and verify binary 0x02 -> 0x01 echo arrives
    store.sendTerminalInput("proj-writing", "sa-direct-1", "echo hi\r\n");
    await new Promise((r) => setTimeout(r, 60));
    expect(receivedBinaryStdin.some((s) => s.text.includes("echo hi"))).toBe(true);
    expect(receivedPty).toContain("ECHO_OK");

    // Release takeover
    store.toggleTakeover("proj-writing", "sa-direct-1", 100, 24);
    await new Promise((r) => setTimeout(r, 60));
    expect(store.activeAgent().takeover).toBe(false);

    // Now simulate takeover RPC failure: must revert to false and expose clear readable error!
    failNextTakeover = true;
    takeoverDelayMs = 20;
    store.toggleTakeover("proj-writing", "sa-direct-1", 100, 24);
    await new Promise((r) => setTimeout(r, 90));
    expect(store.activeAgent().takeover).toBe(false);
    expect(store.ptyErrorForAgent("sa-direct-1") ?? "").toContain("mock conpty error");

    // Simulate mid-session daemon disconnect: must NOT silently stay in empty state with no error
    activeMockWs!.readyState = 3;
    activeMockWs!.onclose?.({ code: 1006, reason: "daemon_lost" });
    expect(store.connectionState()).not.toBe("connected");
    store.clearPtyError("sa-direct-1");
    store.toggleTakeover("proj-writing", "sa-direct-1", 100, 24);
    expect(store.activeAgent().takeover).toBe(false);
    expect(store.ptyErrorForAgent("sa-direct-1") ?? "").toContain("守护进程未连接");

    unsub();
  } finally {
    liveClient.disconnect();
    g.WebSocket = origWs;
  }
});
