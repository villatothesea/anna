import { expect, open, test } from "nsh/test";
import {
  buildVisualReviewComposerPayload,
  createVisualReviewController,
  findActiveVisualReviewSessionForCard,
  formatVisualReviewSummaryMd,
  validateVisualReviewFormInput,
  type VisualReviewDiscoveredTargetDTO,
  type VisualReviewSessionDTO,
  type VisualReviewSubmissionDTO,
} from "../client/visualReviewStore";
import { formatChatMessageTime, formatDateTimeHHMM } from "./ChatView";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("formatDateTimeHHMM & formatChatMessageTime always append YYYY-MM-DD after HH:MM", () => {
  const ts = new Date(2026, 11, 20, 22, 56, 12).getTime();
  expect(formatDateTimeHHMM(ts)).toBe("22:56 2026-12-20");

  // Uses createdAt when present
  expect(formatChatMessageTime({ time: "22:56", createdAt: ts })).toBe("22:56 2026-12-20");

  // Appends YYYY-MM-DD to legacy HH:MM strings without createdAt
  expect(formatChatMessageTime({ time: "09:05" }, ts)).toBe("09:05 2026-12-20");

  // Preserves already-dated strings without duplicating the date
  expect(formatChatMessageTime({ time: "17:42 2026-12-19" }, ts)).toBe("17:42 2026-12-19");

  // Empty time stays empty
  expect(formatChatMessageTime({ time: "" }, ts)).toBe("");
});

test("ChatView renders HH:MM YYYY-MM-DD across user bubbles, assistant bubbles, and collapsed acceptance bars", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  const tsHuman = new Date(2026, 11, 18, 9, 15, 0).getTime();
  const tsAnna = new Date(2026, 11, 19, 14, 30, 0).getTime();
  const tsAutoWake = new Date(2026, 11, 20, 22, 56, 0).getTime();

  await app.host.send("anna.event", {
    seqId: 92001,
    transient: false,
    ts: tsHuman,
    type: "chat.message",
    payload: {
      message: {
        id: "c200-human-date",
        channel: "anna",
        projectId: null,
        senderKind: "human",
        senderName: "VILLA",
        contentMd: "检查消息时间带日期格式",
        createdAt: tsHuman,
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 92002,
    transient: false,
    ts: tsAnna,
    type: "chat.message",
    payload: {
      message: {
        id: "c200-anna-date",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "已收到，所有气泡时间统一带日期。",
        createdAt: tsAnna,
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 92003,
    transient: false,
    ts: tsAutoWake,
    type: "chat.message",
    payload: {
      message: {
        id: "c200-autowake-date",
        channel: "anna",
        projectId: null,
        senderKind: "human",
        senderName: "SYSTEM",
        contentMd: "[Auto-Wake] WORKER-1 已提交本轮交接摘要，请验收合并。\n\n核心改动：完成体验修复。",
        createdAt: tsAutoWake,
      },
    },
  });

  const allText = app.texts().join("\n");
  expect(allText).toContain("09:15 2026-12-18");
  expect(allText).toContain("14:30 2026-12-19");
  expect(allText).toContain("22:56 2026-12-20");
});

test("QueueStrip steering & queued items both expose 退回编辑 (Edit), cancel the item, and append text + attachments into Composer without losing existing draft", async () => {
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: {
      handlers: {
        "anna.rpc": (raw: unknown) => {
          const req = raw as { method: string; params?: Record<string, unknown> };
          rpcCalls.push({ method: req.method, params: req.params ?? {} });
          if (req.method === "chat.queue.cancel") {
            return { cancelled: true };
          }
          return { ok: true };
        },
      },
    },
  });

  // Pre-fill an unsent user draft in Composer (must NOT be overwritten when pulling back a steering message)
  await app.type("id:chat-composer-input", "用户正在写的草稿");
  expect(app.value("id:chat-composer-input")).toBe("用户正在写的草稿");

  // Push a steering item (`mode: "steer"`) and a queued item (`mode: "queue"`)
  await app.host.send("anna.event", {
    seqId: 92101,
    transient: true,
    ts: Date.now(),
    type: "chat.queueUpdated",
    payload: {
      conversationKey: "anna:global",
      items: [
        {
          id: "q-steer-edit",
          conversationKey: "anna:global",
          channel: "anna",
          projectId: null,
          subAgentId: null,
          text: "插话补充：先把输入框滚动修好",
          attachments: [
            {
              id: "att-steer-1",
              name: "steer-shot.png",
              kind: "image",
              mimeType: "image/png",
              dataUrl: SAMPLE_PNG_DATA_URL,
            },
          ],
          mode: "steer",
          createdAt: Date.now(),
        },
        {
          id: "q-normal-edit",
          conversationKey: "anna:global",
          channel: "anna",
          projectId: null,
          subAgentId: null,
          text: "排队第二条消息",
          mode: "queue",
          createdAt: Date.now() + 10,
        },
      ],
    },
  });

  expect(app.layout("id:chat-queue-strip")).not.toBeNull();
  expect(app.layout("id:chat-queue-edit-q-steer-edit")).not.toBeNull();
  expect(app.layout("id:chat-queue-edit-q-normal-edit")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("退回编辑");

  // Click 退回编辑 on the steering item: cancels it, merges text + attachment into Composer without losing draft
  await app.press("id:chat-queue-edit-q-steer-edit");
  expect(app.layout("id:chat-queue-item-q-steer-edit")).toBeNull();
  expect(app.layout("id:chat-queue-item-q-normal-edit")).not.toBeNull();
  expect(app.value("id:chat-composer-input")).toBe("插话补充：先把输入框滚动修好\n\n用户正在写的草稿");
  expect(app.texts().join("\n")).toContain("steer-shot.png");
  expect(
    rpcCalls.some((c) => c.method === "chat.queue.cancel" && c.params.queueId === "q-steer-edit"),
  ).toBe(true);
});

test("validateVisualReviewFormInput & buildVisualReviewComposerPayload enforce loopback safety and non-destructive Composer merge", () => {
  expect(validateVisualReviewFormInput("url", "")).toEqual({ ok: false, reason: "empty" });
  expect(validateVisualReviewFormInput("url", "https://example.com")).toEqual({
    ok: false,
    reason: "non_loopback",
  });
  expect(validateVisualReviewFormInput("url", "127.0.0.1:4179/hero")).toEqual({
    ok: true,
    normalized: "http://127.0.0.1:4179/hero",
  });
  expect(validateVisualReviewFormInput("url", "http://anna.localhost:3000")).toEqual({
    ok: true,
    normalized: "http://anna.localhost:3000/",
  });
  expect(validateVisualReviewFormInput("dir", '  "E:\\dist\\web"  ')).toEqual({
    ok: true,
    normalized: "E:\\dist\\web",
  });

  const merged = buildVisualReviewComposerPayload(
    {
      submissionId: "vrsub-1",
      summaryMd: "### 视觉批注汇总（1 条）\n- #1 按钮间距收紧 4px",
      pins: [
        {
          id: "pin-1",
          index: 1,
          x: 0.4,
          y: 0.3,
          selector: "button.cta",
          tagName: "button",
          textSnippet: "立即体验",
          computedStyleSummary: "120x36px",
          comment: "按钮间距收紧 4px",
          viewport: { width: 1440, height: 900 },
          screenshotDataUrl: SAMPLE_PNG_DATA_URL,
          createdAt: Date.now(),
        },
      ],
    },
    "已有草稿内容",
    [],
  );
  expect(merged.text).toBe("已有草稿内容\n\n### 视觉批注汇总（1 条）\n- #1 按钮间距收紧 4px");
  expect(merged.attachments.length).toBe(1);
  expect(merged.attachments[0]!.name).toBe("visual-pin-#1.png");
  expect(merged.attachments[0]!.kind).toBe("image");
});

test("createVisualReviewController wires visualReview.open/list/submit/close RPCs and stages non-autoSent submissions", async () => {
  const rpcLog: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const sampleSession: VisualReviewSessionDTO = {
    id: "vrev-live-1",
    conversationKey: "anna:global",
    projectId: null,
    subAgentId: null,
    title: "官网首屏",
    targetKind: "url",
    targetUrl: "http://127.0.0.1:4179/",
    targetDir: null,
    proxyUrl: "http://127.0.0.1:51234/",
    proxyPort: 51234,
    status: "active",
    autoSendToConversation: false,
    browserAppLaunched: true,
    browserCommand: "msedge",
    pinCount: 0,
    pins: [],
    lastSubmission: null,
    createdAt: 1000,
    updatedAt: 1000,
  };

  const ctrl = createVisualReviewController({
    callRpc: async <T,>(method: string, params?: Record<string, unknown>) => {
      rpcLog.push({ method, params });
      if (method === "visualReview.open") return { session: sampleSession } as T;
      if (method === "visualReview.list") return { sessions: [sampleSession] } as T;
      if (method === "visualReview.close") return { closed: true, sessionId: "vrev-live-1" } as T;
      return {} as T;
    },
    isDemoMode: () => false,
    activeConversationKey: () => "anna:global",
    activeProjectId: () => null,
    activeSubAgentId: () => null,
  });

  const opened = await ctrl.openSession({ targetUrl: "http://127.0.0.1:4179", title: "官网首屏" });
  expect(opened?.id).toBe("vrev-live-1");
  expect(ctrl.sessions().length).toBe(1);
  expect(ctrl.activeConversationSessions().length).toBe(1);

  const subStaged: VisualReviewSubmissionDTO = {
    submissionId: "vrsub-live-1",
    sessionId: "vrev-live-1",
    conversationKey: "anna:global",
    targetKind: "url",
    targetLabel: "http://127.0.0.1:4179/",
    targetUrl: "http://127.0.0.1:4179/",
    targetDir: null,
    pageUrl: "/",
    pins: [],
    summaryMd: "### 视觉批注汇总（1 条）\n- #1 标题字号偏小",
    note: null,
    autoSent: false,
    dispatchedMessageId: null,
    dispatchedTurnId: null,
    queued: false,
    submittedAt: 2000,
  };
  expect(
    ctrl.ingestServerEvent("visualReview.submitted", {
      session: { ...sampleSession, updatedAt: 2000, lastSubmission: subStaged },
      submission: subStaged,
    }),
  ).toBe(true);
  expect(ctrl.pendingSubmissionsByConv()["anna:global"]?.length).toBe(1);

  // autoSent: true submissions must NOT duplicate into Composer staging
  expect(
    ctrl.ingestServerEvent("visualReview.submitted", {
      session: { ...sampleSession, updatedAt: 3000 },
      submission: { ...subStaged, submissionId: "vrsub-auto-2", autoSent: true },
    }),
  ).toBe(true);
  expect(ctrl.pendingSubmissionsByConv()["anna:global"]?.length).toBe(1);

  const drained = ctrl.consumePendingSubmissions("anna:global");
  expect(drained.length).toBe(1);
  expect(drained[0]!.submissionId).toBe("vrsub-live-1");
  expect(ctrl.pendingSubmissionsByConv()["anna:global"]).toBeUndefined();

  expect(await ctrl.closeSession("vrev-live-1")).toBe(true);
  expect(ctrl.sessions().length).toBe(0);
  expect(rpcLog.map((r) => r.method)).toEqual(["visualReview.open", "visualReview.close"]);
});

test("Desktop Visual Review E2E: Composer entry opens modal, launches URL/Dir proxy, and stages visualReview.submitted into Composer", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // Modal is lazily unmounted initially; Annotation Preview trigger lives in the vertical rail (removed from Composer)
  expect(app.layout("id:visual-review-modal")).toBeNull();
  expect(app.layout("id:composer-visual-review-btn")).toBeNull();
  expect(app.layout("id:rail-visual-review-btn")).not.toBeNull();

  // Open Visual Review modal from Sidebar Rail
  await app.press("id:rail-visual-review-btn");
  expect(app.layout("id:visual-review-modal")).not.toBeNull();

  // Reject non-loopback URL with inline feedback
  await app.clear("id:visual-review-url-input");
  await app.type("id:visual-review-url-input", "https://example.com");
  await app.press("id:visual-review-launch-btn");
  expect(app.layout("id:visual-review-error")).not.toBeNull();

  // Launch valid local Web URL annotator
  await app.clear("id:visual-review-url-input");
  await app.type("id:visual-review-url-input", "http://127.0.0.1:4179");
  await app.type("id:visual-review-title-input", "官网首屏走查");
  await app.press("id:visual-review-launch-btn");
  expect(app.layout("id:visual-review-error")).toBeNull();
  expect(app.layout("id:visual-review-launched-banner")).not.toBeNull();
  expect(app.layout("id:visual-review-active-list")).not.toBeNull();

  // Switch to Static / nsh Dir mode and launch a second directory proxy
  await app.press("id:visual-review-mode-dir");
  await app.clear("id:visual-review-dir-input");
  await app.type("id:visual-review-dir-input", "C:\\workspace\\project\\apps\\website");
  await app.press("id:visual-review-launch-btn");

  const rpcPosts = app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> });
  expect(
    rpcPosts.some(
      (p) => p.method === "visualReview.open" && p.params.targetUrl === "http://127.0.0.1:4179/",
    ),
  ).toBe(true);
  expect(
    rpcPosts.some(
      (p) =>
        p.method === "visualReview.open" &&
        p.params.targetDir === "C:\\workspace\\project\\apps\\website",
    ),
  ).toBe(true);

  // Close modal, type an unsent draft in Composer, then simulate `visualReview.submitted` event from daemon
  await app.press("id:visual-review-modal-close");
  expect(app.layout("id:visual-review-modal")).toBeNull();
  await app.type("id:chat-composer-input", "请按以下落针批注调整：");

  const summaryMd = formatVisualReviewSummaryMd({
    title: "官网首屏走查",
    targetKind: "url",
    targetUrl: "http://127.0.0.1:4179/",
    pageUrl: "/",
    pins: [
      {
        id: "pin-e2e-1",
        index: 1,
        x: 0.5,
        y: 0.25,
        selector: "header > h1",
        tagName: "h1",
        textSnippet: "PROJECT ANNA",
        computedStyleSummary: "48px",
        comment: "主标题上方留白缩小 8px",
        viewport: { width: 1440, height: 900 },
        screenshotDataUrl: SAMPLE_PNG_DATA_URL,
        createdAt: Date.now(),
      },
    ],
  });

  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: Date.now(),
    type: "visualReview.submitted",
    payload: {
      session: {
        id: "demo-vrev-1",
        conversationKey: "anna:global",
        projectId: "proj-app-core",
        projectName: "App-Core",
        subAgentId: null,
        title: "官网首屏走查",
        targetKind: "url",
        targetUrl: "http://127.0.0.1:4179/",
        targetDir: null,
        proxyUrl: "http://127.0.0.1:45001/",
        proxyPort: 45001,
        status: "active",
        autoSendToConversation: false,
        browserAppLaunched: true,
        browserCommand: "msedge --app",
        pinCount: 0,
        pins: [],
        lastSubmission: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      submission: {
        submissionId: "vrsub-e2e-1",
        sessionId: "demo-vrev-1",
        conversationKey: "anna:global",
        targetKind: "url",
        targetLabel: "http://127.0.0.1:4179/",
        targetUrl: "http://127.0.0.1:4179/",
        targetDir: null,
        pageUrl: "/",
        pins: [
          {
            id: "pin-e2e-1",
            index: 1,
            x: 0.5,
            y: 0.25,
            selector: "header > h1",
            tagName: "h1",
            textSnippet: "PROJECT ANNA",
            computedStyleSummary: "48px",
            comment: "主标题上方留白缩小 8px",
            viewport: { width: 1440, height: 900 },
            screenshotDataUrl: SAMPLE_PNG_DATA_URL,
            createdAt: Date.now(),
          },
        ],
        summaryMd,
        note: null,
        autoSent: false,
        dispatchedMessageId: null,
        dispatchedTurnId: null,
        queued: false,
        submittedAt: Date.now(),
      },
    },
  });

  // V2: Submission stages cleanly as a Composer Visual Review Capsule WITHOUT flooding the textarea + attaches screenshot
  const val = app.value("id:chat-composer-input") ?? "";
  expect(val).toBe("请按以下落针批注调整：");
  expect(app.layout("id:composer-visual-review-bar")).not.toBeNull();
  expect(app.layout("id:composer-vr-capsule-vrsub-e2e-1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("官网首屏走查");
  expect(app.texts().join("\n")).toContain("1 条批注");
  expect(app.texts().join("\n")).toContain("visual-pin-#1.png");

  // Clicking capsule opens native Overlay Markdown preview popover with full pin details
  await app.press("id:composer-vr-preview-btn-vrsub-e2e-1");
  expect(app.layout("id:composer-vr-popover-vrsub-e2e-1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("主标题上方留白缩小 8px");

  // Sending merges user draft + visual review capsule Markdown into sent message and clears capsule
  await app.press("id:chat-send-btn");
  expect(app.layout("id:composer-vr-capsule-vrsub-e2e-1")).toBeNull();
  expect(app.texts().join("\n")).toContain("请按以下落针批注调整：");
  expect(app.texts().join("\n")).toContain("主标题上方留白缩小 8px");

  // Reopen modal and close one active proxy session
  await app.press("id:rail-visual-review-btn");
  expect(app.layout("id:visual-review-close-demo-vrev-1")).not.toBeNull();
  await app.press("id:visual-review-close-demo-vrev-1");
  expect(app.layout("id:visual-review-session-demo-vrev-1")).toBeNull();
});

test("C-214 · VisualReviewController supports project/taskCard metadata, list({ projectId }), discoverTargets, and card matching", async () => {
  const rpcLog: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const sessA: VisualReviewSessionDTO = {
    id: "vrev-proj-a",
    conversationKey: "anna:global",
    projectId: "proj-a",
    projectName: "Project A",
    subAgentId: "agent-a",
    taskCardId: "card-212",
    taskCardCode: "C-212",
    taskCardTitle: "官网首屏批注优化",
    title: "官网首屏",
    targetKind: "dir",
    targetUrl: null,
    targetDir: "E:\\ProjectA\\apps\\website",
    proxyUrl: "http://127.0.0.1:52101/",
    proxyPort: 52101,
    status: "active",
    autoSendToConversation: false,
    browserAppLaunched: true,
    browserCommand: "msedge",
    pinCount: 2,
    pins: [],
    lastSubmission: null,
    createdAt: 1000,
    updatedAt: 2000,
  };
  const sessB: VisualReviewSessionDTO = {
    ...sessA,
    id: "vrev-proj-b",
    projectId: "proj-b",
    projectName: "Project B",
    taskCardId: "card-99",
    taskCardCode: "C-099",
    taskCardTitle: "后端监控面板",
    title: "监控面板",
    proxyUrl: "http://127.0.0.1:52102/",
    proxyPort: 52102,
    updatedAt: 1500,
  };
  const discovered: VisualReviewDiscoveredTargetDTO[] = [
    {
      label: "apps/website",
      relativePath: "apps/website",
      dirPath: "E:\\ProjectA\\apps\\website",
      kind: "static",
      suggestedTitle: "Project A · apps/website",
      updatedAt: 3000,
    },
    {
      label: "dist/web",
      relativePath: "dist/web",
      dirPath: "E:\\ProjectA\\dist\\web",
      kind: "nsh_web",
      suggestedTitle: "Project A · dist/web",
      updatedAt: 2500,
    },
  ];

  const ctrl = createVisualReviewController({
    callRpc: async <T,>(method: string, params?: Record<string, unknown>) => {
      rpcLog.push({ method, params });
      if (method === "visualReview.list") {
        const pid = params?.projectId;
        return { sessions: pid === "proj-a" ? [sessA] : [sessA, sessB] } as T;
      }
      if (method === "visualReview.discoverTargets") {
        return {
          projectId: "proj-a",
          projectName: "Project A",
          rootPath: "E:\\ProjectA",
          targets: discovered,
        } as T;
      }
      if (method === "visualReview.open") {
        return { session: sessA, reused: true } as T;
      }
      return {} as T;
    },
    isDemoMode: () => false,
    activeConversationKey: () => "anna:global",
    activeProjectId: () => "proj-a",
    activeSubAgentId: () => null,
    resolveProjectMeta: (pid) =>
      pid === "proj-a" ? { id: "proj-a", name: "Project A", path: "E:\\ProjectA" } : null,
  });

  // Full list populates both projects
  await ctrl.listSessions();
  expect(ctrl.sessions().length).toBe(2);

  // Project-scoped list preserves other project's cached sessions while refreshing proj-a
  const scoped = await ctrl.listSessions({ projectId: "proj-a" });
  expect(scoped.map((s) => s.id)).toEqual(["vrev-proj-a"]);
  expect(ctrl.sessions().length).toBe(2);

  // discoverTargets caches per-project candidates
  const disc = await ctrl.discoverTargets("proj-a");
  expect(disc.targets.length).toBe(2);
  expect(ctrl.discoveredByProject()["proj-a"]?.map((t) => t.relativePath)).toEqual([
    "apps/website",
    "dist/web",
  ]);

  // openSession forwards projectId, taskCardId, openWindow
  await ctrl.openSession({
    targetDir: "E:\\ProjectA\\apps\\website",
    projectId: "proj-a",
    taskCardId: "card-212",
    taskCardCode: "C-212",
    openWindow: true,
  });
  const openCall = rpcLog.find((c) => c.method === "visualReview.open");
  expect(openCall?.params?.projectId).toBe("proj-a");
  expect(openCall?.params?.taskCardId).toBe("card-212");
  expect(openCall?.params?.openWindow).toBe(true);

  // Task card matcher resolves active session strictly by card id / code
  expect(
    findActiveVisualReviewSessionForCard(ctrl.sessions(), {
      id: "card-212",
      code: "C-212",
      projectId: "proj-a",
    })?.id,
  ).toBe("vrev-proj-a");
  expect(
    findActiveVisualReviewSessionForCard(ctrl.sessions(), {
      id: "card-missing",
      code: "C-404",
      projectId: "proj-a",
    }),
  ).toBeNull();
});

test("C-214 · VisualReviewModal isolates proxies by project with C-xxx badges and auto-discovers static/nsh targets for 1-click launch", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // Push two active sessions from different projects via live daemon events
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: Date.now(),
    type: "visualReview.sessionUpdated",
    payload: {
      session: {
        id: "vrev-app-core-1",
        conversationKey: "anna:global",
        projectId: "proj-app-core",
        projectName: "App-Core",
        subAgentId: null,
        taskCardId: "card-app-1",
        taskCardCode: "C-214",
        taskCardTitle: "批注预览隔离与嗅探",
        title: "App-Core 官网预览",
        targetKind: "dir",
        targetUrl: null,
        targetDir: "C:\\workspace\\project\\apps\\website",
        proxyUrl: "http://127.0.0.1:53001/",
        proxyPort: 53001,
        status: "active",
        autoSendToConversation: false,
        browserAppLaunched: true,
        browserCommand: "msedge",
        pinCount: 1,
        pins: [],
        lastSubmission: null,
        createdAt: Date.now() - 2000,
        updatedAt: Date.now() - 1000,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: Date.now(),
    type: "visualReview.sessionUpdated",
    payload: {
      session: {
        id: "vrev-api-svc-1",
        conversationKey: "anna:global",
        projectId: "proj-api-service",
        projectName: "API-Service",
        subAgentId: null,
        taskCardId: "card-api-1",
        taskCardCode: "C-108",
        taskCardTitle: "限流监控页",
        title: "API 监控预览",
        targetKind: "url",
        targetUrl: "http://127.0.0.1:4190/",
        targetDir: null,
        proxyUrl: "http://127.0.0.1:53002/",
        proxyPort: 53002,
        status: "active",
        autoSendToConversation: false,
        browserAppLaunched: true,
        browserCommand: "msedge",
        pinCount: 0,
        pins: [],
        lastSubmission: null,
        createdAt: Date.now() - 3000,
        updatedAt: Date.now() - 2000,
      },
    },
  });

  // Open modal: defaults to Current Project (App-Core), isolating out API-Service session
  await app.press("id:rail-visual-review-btn");
  expect(app.layout("id:visual-review-session-vrev-app-core-1")).not.toBeNull();
  expect(app.layout("id:visual-review-session-card-vrev-app-core-1")).not.toBeNull();
  expect(app.layout("id:visual-review-session-vrev-api-svc-1")).toBeNull();
  expect(app.texts().join("\n")).toContain("C-214");

  // Switch to All Projects: both sessions appear with project tag on each
  await app.press("id:visual-review-scope-all");
  expect(app.layout("id:visual-review-session-vrev-app-core-1")).not.toBeNull();
  expect(app.layout("id:visual-review-session-vrev-api-svc-1")).not.toBeNull();
  expect(app.layout("id:visual-review-session-project-vrev-api-svc-1")).not.toBeNull();

  // Switch to Static / nsh Dir mode: auto-calls visualReview.discoverTargets({ projectId }) & renders quick chips
  await app.press("id:visual-review-mode-dir");
  expect(app.layout("id:visual-review-discovered-list")).not.toBeNull();
  expect(app.layout("id:visual-review-discovered-chip-apps-website")).not.toBeNull();
  expect(app.layout("id:visual-review-discovered-chip-dist-web")).not.toBeNull();

  // One-click launch on `dist/web` chip dispatches visualReview.open with targetDir + projectId + openWindow
  await app.press("id:visual-review-discovered-open-dist-web");
  const rpcPosts = app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> });

  expect(
    rpcPosts.some(
      (p) => p.method === "visualReview.discoverTargets" && p.params.projectId === "proj-app-core",
    ),
  ).toBe(true);
  expect(
    rpcPosts.some(
      (p) =>
        p.method === "visualReview.open" &&
        p.params.projectId === "proj-app-core" &&
        p.params.openWindow === true &&
        typeof p.params.targetDir === "string" &&
        p.params.targetDir.endsWith("dist\\web"),
    ),
  ).toBe(true);
});

test("C-214 · BriefingV2Board task card reactively shows 1-click 打开批注预览 button on live visualReview.sessionUpdated and hides on close", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  const now = Date.now();
  // 1. Push an active C-214 task card into BriefingV2Board
  await app.host.send("anna.event", {
    seqId: 93001,
    transient: false,
    ts: now,
    type: "taskCard.created",
    payload: {
      card: {
        id: "tc-vr-direct-214",
        projectId: "proj-app-core",
        seq: 214,
        code: "C-214",
        title: "官网可视化批注直达验证",
        status: "review",
        kind: "feature",
        subAgentId: "agent-ui-1",
        workerCode: "UI-POLISH",
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        isolationMode: "worktree",
        branch: "wt/ui-polish-c-214",
        baseCommit: "850a4a75",
        headCommit: "950a4a75",
        commits: [],
        changedFiles: ["apps/website/index.html"],
        affectedChannels: ["website"],
        items: [{ id: "chk_vr_1", title: "完成官网首屏精修", checked: true, updatedAt: now }],
        createdAt: now - 5000,
        updatedAt: now,
      },
    },
  });

  expect(app.layout("id:briefing-v2-card-tc-vr-direct-214")).not.toBeNull();
  // Before any visual review session is linked, no direct preview button exists
  expect(app.layout("id:briefing-v2-card-visual-review-tc-vr-direct-214")).toBeNull();

  // 2. Agent opens a Visual Review session bound to this C-214 card -> daemon emits live sessionUpdated
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: now + 100,
    type: "visualReview.sessionUpdated",
    payload: {
      session: {
        id: "vrev-card-214",
        conversationKey: "anna:global",
        projectId: "proj-app-core",
        projectName: "App-Core",
        subAgentId: "agent-ui-1",
        taskCardId: "tc-vr-direct-214",
        taskCardCode: "C-214",
        taskCardTitle: "官网可视化批注直达验证",
        title: "官网首屏批注窗",
        targetKind: "dir",
        targetUrl: null,
        targetDir: "C:\\workspace\\project\\apps\\website",
        proxyUrl: "http://127.0.0.1:53214/",
        proxyPort: 53214,
        status: "active",
        autoSendToConversation: false,
        browserAppLaunched: false,
        browserCommand: null,
        pinCount: 0,
        pins: [],
        lastSubmission: null,
        createdAt: now + 100,
        updatedAt: now + 100,
      },
    },
  });

  // Compact direct button appears immediately on the C-214 card
  expect(app.layout("id:briefing-v2-card-visual-review-tc-vr-direct-214")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("打开批注预览");

  // 3. Clicking the button dispatches visualReview.open with projectId, taskCardId, openWindow: true
  await app.press("id:briefing-v2-card-visual-review-tc-vr-direct-214");
  const rpcPosts = app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> });
  expect(
    rpcPosts.some(
      (p) =>
        p.method === "visualReview.open" &&
        p.params.projectId === "proj-app-core" &&
        p.params.taskCardId === "tc-vr-direct-214" &&
        p.params.taskCardCode === "C-214" &&
        p.params.targetDir === "C:\\workspace\\project\\apps\\website" &&
        p.params.openWindow === true,
    ),
  ).toBe(true);

  // 4. Closing the session hides the direct button reactively
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: now + 200,
    type: "visualReview.sessionUpdated",
    payload: {
      session: {
        id: "vrev-card-214",
        conversationKey: "anna:global",
        projectId: "proj-app-core",
        projectName: "App-Core",
        subAgentId: "agent-ui-1",
        taskCardId: "tc-vr-direct-214",
        taskCardCode: "C-214",
        taskCardTitle: "官网可视化批注直达验证",
        title: "官网首屏批注窗",
        targetKind: "dir",
        targetUrl: null,
        targetDir: "C:\\workspace\\project\\apps\\website",
        proxyUrl: "http://127.0.0.1:53214/",
        proxyPort: 53214,
        status: "closed",
        autoSendToConversation: false,
        browserAppLaunched: false,
        browserCommand: null,
        pinCount: 0,
        pins: [],
        lastSubmission: null,
        createdAt: now + 100,
        updatedAt: now + 200,
      },
    },
  });
  expect(app.layout("id:briefing-v2-card-visual-review-tc-vr-direct-214")).toBeNull();
});

test("C-249 V2 · Modal auto-discovers NSH & Web targets immediately on open, launches NSH independent hot preview (native & web), and Composer capsule supports remove & expand-to-draft", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // 1. Open modal -> project auto-discovery fires immediately without switching tabs, showing NSH app + static targets
  await app.press("id:rail-visual-review-btn");
  expect(app.layout("id:visual-review-discovered-section")).not.toBeNull();
  expect(app.layout("id:visual-review-discovered-chip-apps-desktop")).not.toBeNull();
  expect(app.layout("id:visual-review-discovered-chip-apps-website")).not.toBeNull();

  // One-click NSH Native Hot Preview launch
  await app.press("id:visual-review-discovered-open-apps-desktop");
  // One-click NSH Web + Pin Proxy launch
  await app.press("id:visual-review-discovered-open-web-apps-desktop");

  const rpcPosts = app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> });

  expect(
    rpcPosts.some(
      (p) =>
        p.method === "visualReview.open" &&
        p.params.nshMode === "native" &&
        typeof p.params.targetNshDir === "string" &&
        p.params.targetNshDir.endsWith("apps\\desktop"),
    ),
  ).toBe(true);
  expect(
    rpcPosts.some(
      (p) =>
        p.method === "visualReview.open" &&
        p.params.nshMode === "web" &&
        typeof p.params.targetNshDir === "string" &&
        p.params.targetNshDir.endsWith("apps\\desktop"),
    ),
  ).toBe(true);

  await app.press("id:visual-review-modal-close");

  // 2. Stage two visual review capsules: remove one, expand the other into Composer draft
  const sendSub = async (submissionId: string, title: string, comment: string) => {
    const summaryMd = formatVisualReviewSummaryMd({
      title,
      targetKind: "url",
      targetUrl: "http://127.0.0.1:4179/",
      pins: [
        {
          id: `pin-${submissionId}`,
          index: 1,
          x: 0.3,
          y: 0.4,
          selector: "main > section",
          tagName: "section",
          textSnippet: "Hero",
          computedStyleSummary: "800x400px",
          comment,
          viewport: { width: 1280, height: 800 },
          createdAt: Date.now(),
        },
      ],
    });
    await app.host.send("anna.event", {
      seqId: 0,
      transient: true,
      ts: Date.now(),
      type: "visualReview.submitted",
      payload: {
        session: {
          id: "demo-vrev-cap",
          conversationKey: "anna:global",
          projectId: "proj-app-core",
          projectName: "App-Core",
          subAgentId: null,
          title,
          targetKind: "url",
          targetUrl: "http://127.0.0.1:4179/",
          targetDir: null,
          proxyUrl: "http://127.0.0.1:45123/",
          proxyPort: 45123,
          status: "active",
          autoSendToConversation: false,
          browserAppLaunched: true,
          browserCommand: null,
          pinCount: 0,
          pins: [],
          lastSubmission: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        submission: {
          submissionId,
          sessionId: "demo-vrev-cap",
          conversationKey: "anna:global",
          title,
          targetKind: "url",
          targetLabel: "http://127.0.0.1:4179/",
          targetUrl: "http://127.0.0.1:4179/",
          targetDir: null,
          pageUrl: "/",
          pins: [
            {
              id: `pin-${submissionId}`,
              index: 1,
              x: 0.3,
              y: 0.4,
              selector: "main > section",
              tagName: "section",
              textSnippet: "Hero",
              computedStyleSummary: "800x400px",
              comment,
              viewport: { width: 1280, height: 800 },
              createdAt: Date.now(),
            },
          ],
          summaryMd,
          note: null,
          autoSent: false,
          dispatchedMessageId: null,
          dispatchedTurnId: null,
          queued: false,
          submittedAt: Date.now(),
        },
      },
    });
  };

  await sendSub("vrsub-rem-1", "待移除批注", "这条将被移除");
  await sendSub("vrsub-exp-2", "待展开批注", "这段展开到输入框编辑");

  expect(app.layout("id:composer-vr-capsule-vrsub-rem-1")).not.toBeNull();
  expect(app.layout("id:composer-vr-capsule-vrsub-exp-2")).not.toBeNull();

  // Remove first capsule
  await app.press("id:composer-vr-remove-vrsub-rem-1");
  expect(app.layout("id:composer-vr-capsule-vrsub-rem-1")).toBeNull();
  expect(app.layout("id:composer-vr-capsule-vrsub-exp-2")).not.toBeNull();

  // Open preview popover & click "展开到输入框" on second capsule
  await app.press("id:composer-vr-preview-btn-vrsub-exp-2");
  expect(app.layout("id:composer-vr-expand-vrsub-exp-2")).not.toBeNull();
  await app.press("id:composer-vr-expand-vrsub-exp-2");
  expect(app.layout("id:composer-vr-capsule-vrsub-exp-2")).toBeNull();
  expect(app.value("id:chat-composer-input") ?? "").toContain("这段展开到输入框编辑");
});

test("C-280: VisualReviewModal keeps single-row project pills, unclipped first discovered row, and separated footer breathing room with 12+ projects", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // Seed 8 additional projects (12 total) to reproduce multi-row project pill crowding
  for (let i = 1; i <= 8; i++) {
    await app.host.send("anna.event", {
      seqId: 98000 + i,
      transient: false,
      ts: Date.now() + i,
      type: "project.created",
      payload: {
        project: {
          id: `proj-extra-${i}`,
          slug: `extra-proj-${i}`,
          name: `ExtraProject-${i}`,
          rootPath: `C:\\workspace\\extra-${i}`,
          botKind: "dev",
          isArchived: false,
          memoryVersion: 1,
          createdAt: Date.now() + i,
          updatedAt: Date.now() + i,
        },
      },
    });
  }

  await app.press("id:rail-visual-review-btn");

  const modalBox = app.layout("id:visual-review-modal")!;
  const topChromeBox = app.layout("id:visual-review-top-chrome")!;
  const switcherBox = app.layout("id:visual-review-project-switcher")!;
  const bodyScrollBox = app.layout("id:visual-review-body-scroll")!;
  const discoveredSectionBox = app.layout("id:visual-review-discovered-section")!;
  const discoveredHeaderBox = app.layout("id:visual-review-discovered-header")!;
  const firstChipBox = app.layout("id:visual-review-discovered-chip-apps-desktop")!;
  const footerBox = app.layout("id:visual-review-footer")!;
  const launchBtnBox = app.layout("id:visual-review-launch-btn")!;
  const cancelBtnBox = app.layout("id:visual-review-cancel-btn")!;

  expect(modalBox).not.toBeNull();
  expect(topChromeBox).not.toBeNull();
  expect(switcherBox).not.toBeNull();
  expect(bodyScrollBox).not.toBeNull();
  expect(discoveredSectionBox).not.toBeNull();
  expect(discoveredHeaderBox).not.toBeNull();
  expect(firstChipBox).not.toBeNull();
  expect(footerBox).not.toBeNull();
  expect(launchBtnBox).not.toBeNull();
  expect(cancelBtnBox).not.toBeNull();

  // 1. Project switcher stays strictly single-row even with 12+ projects
  expect(switcherBox.height).toBeLessThanOrEqual(32);

  // 2. Top chrome & scroll body never overlap; discovered header + 1st row sit cleanly unclipped inside scroll viewport
  expect(bodyScrollBox.y).toBeGreaterThanOrEqual(topChromeBox.y + topChromeBox.height - 0.5);
  expect(discoveredSectionBox.y).toBeGreaterThanOrEqual(bodyScrollBox.y + 10);
  expect(discoveredHeaderBox.y).toBeGreaterThanOrEqual(discoveredSectionBox.y + 8);
  expect(firstChipBox.y).toBeGreaterThanOrEqual(discoveredHeaderBox.y + discoveredHeaderBox.height);
  expect(firstChipBox.height).toBeGreaterThanOrEqual(30);

  // 3. Footer is pinned outside the scroll body with clear top padding and comfortable bottom breathing room
  expect(footerBox.y).toBeGreaterThanOrEqual(bodyScrollBox.y + bodyScrollBox.height - 0.5);
  expect(launchBtnBox.y - footerBox.y).toBeGreaterThanOrEqual(10);
  expect((modalBox.y + modalBox.height) - (launchBtnBox.y + launchBtnBox.height)).toBeGreaterThanOrEqual(12);
});
