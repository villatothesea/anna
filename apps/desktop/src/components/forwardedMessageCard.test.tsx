import { expect, open, test } from "nsh/test";
import { formatMessageHeaderDisplay } from "./ChatView";
import {
  buildForwardedPreviewSnippet,
  formatForwardedHeaderLabel,
} from "./ForwardedMessageCard";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

let fwdTestSeq = 99600;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
  extra?: { projectId?: string; subAgentId?: string },
) {
  fwdTestSeq += 1;
  await app.host.send("anna.event", {
    seqId: fwdTestSeq,
    transient: false,
    ts: Date.now(),
    type,
    ...(extra ?? {}),
    payload,
  });
}

test("formatForwardedHeaderLabel & buildForwardedPreviewSnippet format zh/en headers and clean previews", () => {
  const fwd = {
    subAgentId: "sa_arch_1",
    projectId: "proj_anna",
    code: "ARCH-AUDITOR-1",
    modelLabel: "gemini-4-carbon (high)",
    cardCode: "C-266",
    projectName: "PROJECT ANNA",
    seqId: 42,
    charCount: 1280,
    note: "完整审计结论已零拷贝直转",
  };
  expect(formatForwardedHeaderLabel(fwd, "zh")).toBe(
    "转发自 ARCH-AUDITOR-1 · gemini-4-carbon (high) · C-266",
  );
  expect(formatForwardedHeaderLabel(fwd, "en")).toBe(
    "Forwarded from ARCH-AUDITOR-1 · gemini-4-carbon (high) · C-266",
  );
  expect(
    formatForwardedHeaderLabel({ ...fwd, cardCode: null }, "zh"),
  ).toBe("转发自 ARCH-AUDITOR-1 · gemini-4-carbon (high)");

  const preview = buildForwardedPreviewSnippet(
    "## 深度审计结论\n\n- **核心收益**：省去 `75%` 编排唤醒 Token\n\n```ts\nconst x = 1;\n```\n",
    120,
  );
  expect(preview).toContain("深度审计结论");
  expect(preview).toContain("核心收益");
  expect(preview).not.toContain("##");
  expect(preview).not.toContain("**");

  // P2-4: Internal `forwarded_message` subtag must NEVER render as a model badge in the message header
  const headerDisplay = formatMessageHeaderDisplay({
    kind: "anna",
    sender: "ANNA",
    subtag: "forwarded_message",
    forwardedFrom: fwd,
  });
  expect(headerDisplay.sender).toBe("ANNA");
  expect(headerDisplay.metaText).toBe("");
  expect(headerDisplay.cliId).toBeUndefined();
});

test("ForwardedMessageCard renders collapsible quote box with header attribution, full Markdown on expand, and jump-to-source", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  const reportMd = [
    "## 架构审计核心结论",
    "",
    "| 模块 | 状态 | 量化指标 |",
    "| --- | --- | --- |",
    "| JoinCoordinator | 已落地 | 4路并发->1次唤醒 |",
    "",
    "详细结论见正文，**零拷贝转发测试标记：ZERO_COPY_BODY_TOKEN_987**。",
  ].join("\n");

  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "msg-fwd-demo-1",
      seqId: 99601,
      channel: "anna",
      projectId: "p-anna",
      subAgentId: "sa-1",
      senderKind: "anna",
      senderName: "ANNA",
      subtag: "forwarded_message",
      contentMd: reportMd,
      meta: {
        forwardedFrom: {
          subAgentId: "sa-1",
          projectId: "p-anna",
          code: "ARCH-AUDITOR-1",
          modelLabel: "gemini-4-carbon (high)",
          cardCode: "C-266",
          projectName: "PROJECT ANNA",
          seqId: 51,
          charCount: reportMd.length,
          note: "审计原稿零拷贝直转，可点展开查看表格",
        },
      },
      createdAt: Date.now(),
    },
  });

  // 1. Forwarded card, note, header label, toggle & jump button are rendered
  expect(app.layout("id:forwarded-card-msg-fwd-demo-1")).not.toBeNull();
  expect(app.layout("id:forwarded-note-msg-fwd-demo-1")).not.toBeNull();
  expect(
    app.shows("id:forwarded-header-msg-fwd-demo-1 >> text:转发自 ARCH-AUDITOR-1 · gemini-4-carbon (high) · C-266"),
  ).toBe(true);
  expect(app.layout("id:forwarded-toggle-msg-fwd-demo-1")).not.toBeNull();
  expect(app.layout("id:forwarded-jump-msg-fwd-demo-1")).not.toBeNull();
  // Collapsed initially: preview visible, full Markdown body NOT mounted yet (LazyCollapsible)
  expect(app.layout("id:forwarded-preview-msg-fwd-demo-1")).not.toBeNull();
  expect(app.layout("id:forwarded-body-msg-fwd-demo-1")).toBeNull();

  // 2. Click expand -> full MarkdownMessage mounts and toggle label switches to 收起
  await app.press("id:forwarded-toggle-msg-fwd-demo-1");
  expect(app.layout("id:forwarded-body-msg-fwd-demo-1")).not.toBeNull();
  expect(app.layout("id:chat-msg-md-msg-fwd-demo-1")).not.toBeNull();
  expect(app.shows("id:forwarded-toggle-msg-fwd-demo-1 >> text:收起")).toBe(true);
  expect(app.texts().join("\n")).toContain("ZERO_COPY_BODY_TOKEN_987");

  // 3. Click collapse -> returns to collapsed state with 展开全文
  await app.press("id:forwarded-toggle-msg-fwd-demo-1");
  expect(app.shows("id:forwarded-toggle-msg-fwd-demo-1 >> text:展开全文")).toBe(true);
  // P2-4: Raw internal `forwarded_message` subtag must not leak onto screen
  expect(app.texts().join("\n")).not.toContain("forwarded_message");
});

test("ForwardedMessageCard falls back to standard MarkdownMessage when daemon syncs v2ForwardCard=false", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // P1-3: Hydrate daemon snapshot carrying public-release featureFlags (v2ForwardCard=false)
  await app.host.send("anna.snapshot", {
    featureFlags: {
      v2Orchestration: false,
      v2Memory: false,
      v2ForwardCard: false,
      v2Probe: false,
    },
  });

  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "msg-fwd-disabled-1",
      seqId: 99610,
      channel: "anna",
      projectId: "p-anna",
      subAgentId: "sa-1",
      senderKind: "anna",
      senderName: "ANNA",
      subtag: "forwarded_message",
      contentMd: "公开外发回退标准渲染：**FALLBACK_STANDARD_MARKDOWN_TOKEN_42**",
      meta: {
        forwardedFrom: {
          subAgentId: "sa-1",
          projectId: "p-anna",
          code: "ARCH-AUDITOR-1",
          modelLabel: "gemini-4-carbon (high)",
          cardCode: "C-266",
          projectName: "PROJECT ANNA",
          seqId: 52,
          charCount: 64,
        },
      },
      createdAt: Date.now(),
    },
  });

  // Forwarded card is gated off; message falls back seamlessly to standard MarkdownMessage without subtag leak
  expect(app.layout("id:forwarded-card-msg-fwd-disabled-1")).toBeNull();
  expect(app.layout("id:chat-msg-md-msg-fwd-disabled-1")).not.toBeNull();
  const screenText = app.texts().join("\n");
  expect(screenText).toContain("FALLBACK_STANDARD_MARKDOWN_TOKEN_42");
  expect(screenText).not.toContain("forwarded_message");
});
