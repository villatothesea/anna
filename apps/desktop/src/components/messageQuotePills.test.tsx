import { expect, open, test } from "nsh/test";
import { composeMessageWithQuotes, formatMarkdownQuotes } from "./ChatView";
import {
  extractLeadingQuotes,
  extractMessageQuotes,
  formatQuotePillBadge,
  formatQuotePillSummary,
} from "./MessageQuotePills";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

let quoteTestSeq = 99200;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
  extra?: { projectId?: string; subAgentId?: string },
) {
  quoteTestSeq += 1;
  await app.host.send("anna.event", {
    seqId: quoteTestSeq,
    transient: false,
    ts: Date.now(),
    type,
    ...(extra ?? {}),
    payload,
  });
}

test("extractLeadingQuotes preserves multi-line formatting, blank lines, bullets, indentation & nested quotes", () => {
  const originalSnippet = [
    "设计要点：",
    "",
    "- 第一条结论",
    "  - 缩进子项 A",
    "    - 二级缩进 B",
    "> 嵌套引用内容",
  ].join("\n");

  const composed = composeMessageWithQuotes(
    [{ id: "q1", text: originalSnippet }],
    "请按这个方案直接落地。",
  );

  const parsed = extractLeadingQuotes(composed);
  expect(parsed.quotes).toHaveLength(1);
  expect(parsed.quotes[0]!.rawText).toBe(originalSnippet);
  expect(parsed.quotes[0]!.lineCount).toBe(6);
  expect(parsed.quotes[0]!.charCount).toBe(originalSnippet.length);
  expect(parsed.quotes[0]!.summary).toBe("设计要点：");
  expect(parsed.body).toBe("请按这个方案直接落地。");
});

test("extractLeadingQuotes handles multiple leading quote blocks, quote-only messages & non-leading blockquotes", () => {
  // Multiple consecutive leading quotes separated by blank lines
  const multi = composeMessageWithQuotes(
    [
      { id: "q1", text: "第一段引用\n第二行" },
      { id: "q2", text: "第二段引用" },
    ],
    "合并看一下这两处。",
  );
  const parsedMulti = extractLeadingQuotes(multi);
  expect(parsedMulti.quotes).toHaveLength(2);
  expect(parsedMulti.quotes[0]!.rawText).toBe("第一段引用\n第二行");
  expect(parsedMulti.quotes[0]!.lineCount).toBe(2);
  expect(parsedMulti.quotes[1]!.rawText).toBe("第二段引用");
  expect(parsedMulti.quotes[1]!.lineCount).toBe(1);
  expect(parsedMulti.body).toBe("合并看一下这两处。");

  // Quote-only message (no body)
  const quoteOnly = formatMarkdownQuotes([{ id: "q1", text: "仅引用内容\n无额外正文" }]);
  const parsedOnly = extractLeadingQuotes(quoteOnly);
  expect(parsedOnly.quotes).toHaveLength(1);
  expect(parsedOnly.quotes[0]!.rawText).toBe("仅引用内容\n无额外正文");
  expect(parsedOnly.body).toBe("");

  // Non-leading blockquote must NOT be extracted
  const bodyFirst = "普通正文开头\n\n> 文中普通引用块\n> 第二行";
  const parsedBodyFirst = extractLeadingQuotes(bodyFirst);
  expect(parsedBodyFirst.quotes).toHaveLength(0);
  expect(parsedBodyFirst.body).toBe(bodyFirst);

  // Empty `>` lines only must NOT lose text or create empty pills
  const emptyQuote = ">   \n>\n\n真实正文";
  const parsedEmpty = extractLeadingQuotes(emptyQuote);
  expect(parsedEmpty.quotes).toHaveLength(0);
  expect(parsedEmpty.body).toBe(emptyQuote);
});

test("extractMessageQuotes supports structured quotes and format helpers support zh/en locales", () => {
  const res = extractMessageQuotes({
    text: "> 重复片段\n\n正文内容",
    quotes: [
      { id: "s1", text: "重复片段", source: "ANNA" },
      { id: "s2", text: "结构化引用\n  缩进行", source: "WORKER" },
    ],
  });
  expect(res.quotes).toHaveLength(2);
  expect(res.quotes[0]!.source).toBe("ANNA");
  expect(res.quotes[1]!.rawText).toBe("结构化引用\n  缩进行");
  expect(res.body).toBe("正文内容");

  expect(formatQuotePillSummary("\n\n  首行内容   带空格  \n第二行")).toBe("首行内容 带空格");
  expect(formatQuotePillSummary("a".repeat(50), 12)).toBe(`${"a".repeat(11)}…`);

  expect(formatQuotePillBadge({ lineCount: 4, charCount: 80 }, "zh")).toBe("4行");
  expect(formatQuotePillBadge({ lineCount: 4, charCount: 80 }, "en")).toBe("4L");
  expect(formatQuotePillBadge({ lineCount: 1, charCount: 15 }, "zh")).toBe("15字");
  expect(formatQuotePillBadge({ lineCount: 1, charCount: 15 }, "en")).toBe("15c");
});

test("User message renders leading quotes as compact pills with Markdown-rendered hover popover, while AI blockquotes stay untouched", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  const quotedRaw = [
    "**核心步骤**：检查 `RightPane.tsx` 与 [RightPane.tsx](file:///C:/workspace/project/apps/desktop/src/components/RightPane.tsx)",
    "",
    "- 保持紧凑胶囊外观",
    "  - 悬停展示 Markdown 渲染与层级缩进",
    "  - 支持移入浮层复制原文",
  ].join("\n");

  const userContent = composeMessageWithQuotes(
    [{ id: "q1", text: quotedRaw }],
    "按这个要求帮我改一下。",
  );

  // 1. Inject user message with leading multi-line Markdown quote + body
  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "msg-quote-user-1",
      channel: "anna",
      senderKind: "human",
      senderName: "VILLA",
      contentMd: userContent,
      createdAt: Date.now(),
    },
  });

  // 2. Inject AI message that ALSO starts with a Markdown blockquote (must NOT become a quote pill)
  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "msg-quote-ai-1",
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "> 这是 AI 回复中的普通 Markdown 引用块\n\n正常正文回复。",
      createdAt: Date.now() + 1,
    },
  });

  // User message shows compact quote pill + body, NOT raw blockquote
  expect(app.layout("id:msg-quote-pills-msg-quote-user-1")).not.toBeNull();
  expect(app.layout("id:msg-quote-pill-msg-quote-user-1-q1")).not.toBeNull();
  expect(app.shows("id:msg-quote-pill-msg-quote-user-1-q1 >> text:5行")).toBe(true);
  expect(app.layout("id:chat-msg-human-tv-msg-quote-user-1")).not.toBeNull();
  // Quoted bullet items are NOT expanded inline before hovering
  expect(app.texts().join("\n")).not.toContain("支持移入浮层复制原文");

  // AI message does NOT render quote pills
  expect(app.layout("id:msg-quote-pills-msg-quote-ai-1")).toBeNull();
  expect(app.layout("id:chat-msg-md-msg-quote-ai-1")).not.toBeNull();

  // Hovering the user quote pill opens the HoverCard popover with real Markdown rendering
  await app.hover("id:msg-quote-pill-msg-quote-user-1-q1");
  await app.waitFor("id:msg-quote-popover-msg-quote-user-1-q1");
  expect(app.layout("id:msg-quote-popover-scroll-msg-quote-user-1-q1")).not.toBeNull();
  expect(app.layout("id:msg-quote-popover-text-msg-quote-user-1-q1")).not.toBeNull();
  // Rendered Markdown content & file capsule link appear (no raw `**` or `[...](file:///...)` exposed)
  const popoverAllText = app.texts().join("\n");
  expect(popoverAllText).toContain("核心步骤");
  expect(popoverAllText).toContain("保持紧凑胶囊外观");
  expect(popoverAllText).toContain("支持移入浮层复制原文");
  expect(popoverAllText).not.toContain("**核心步骤**");
  expect(popoverAllText).not.toContain("file:///C:/workspace/project");
  expect(app.layout("id:msg-quote-popover-msg-quote-user-1-q1 >> id:md-file-link-RightPane.tsx")).not.toBeNull();

  // Moving mouse into the popover keeps it open past closeDelay (240ms)
  await app.hover("id:msg-quote-popover-msg-quote-user-1-q1");
  await app.wait(320);
  expect(app.layout("id:msg-quote-popover-msg-quote-user-1-q1")).not.toBeNull();

  // Clicking Copy inside the popover still writes the exact original Markdown source to clipboard
  await app.press("id:msg-quote-copy-msg-quote-user-1-q1");
  expect(app.clipboard()).toBe(quotedRaw);
});

test("extractLeadingQuotes handles multi-paragraph blank quote lines (`> A\\n>\\n> B`), leading spaces & BOM", () => {
  const multiPara = "> 第一段\n>\n> 第二段\n\n请处理上面两段。";
  const parsed = extractLeadingQuotes(multiPara);
  expect(parsed.quotes).toHaveLength(1);
  expect(parsed.quotes[0]!.rawText).toBe("第一段\n\n第二段");
  expect(parsed.quotes[0]!.lineCount).toBe(3);
  expect(parsed.quotes[0]!.summary).toBe("第一段");
  expect(parsed.body).toBe("请处理上面两段。");

  const spacedBom = "\uFEFF  > 缩进引用第一段\n  >\n  > 缩进引用第二段\n\n正文回复";
  const parsedSpaced = extractLeadingQuotes(spacedBom);
  expect(parsedSpaced.quotes).toHaveLength(1);
  expect(parsedSpaced.quotes[0]!.rawText).toBe("缩进引用第一段\n\n缩进引用第二段");
  expect(parsedSpaced.quotes[0]!.lineCount).toBe(3);
  expect(parsedSpaced.body).toBe("正文回复");
});

test("Quote hover preview survives scrolled chat, CenterStage tab switches, session switches, and works on Composer quote capsules", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. Pump 25 messages so the chat Scroll container actually scrolls
  for (let i = 0; i < 25; i += 1) {
    await emitDemoEvent(app, "chat.message", {
      message: {
        id: `msg-quote-filler-${i}`,
        channel: "anna",
        senderKind: i % 2 === 0 ? "human" : "anna",
        senderName: i % 2 === 0 ? "VILLA" : "ANNA",
        contentMd: `Filler turn #${i}\n\nLine 2\nLine 3\nLine 4`,
        createdAt: Date.now() + i,
      },
    });
  }

  const multiParaQuote = "第一段引用\n\n第二段引用\n- 关键细节";
  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "msg-quote-scrolled-1",
      channel: "anna",
      senderKind: "human",
      senderName: "VILLA",
      contentMd: composeMessageWithQuotes([{ id: "q1", text: multiParaQuote }], "请按这两段排查。"),
      createdAt: Date.now() + 100,
    },
  });
  await app.wait(120);

  // 2. Hover quote pill inside deeply scrolled chat -> popover opens cleanly inside viewport
  await app.hover("id:msg-quote-pill-msg-quote-scrolled-1-q1");
  await app.waitFor("id:msg-quote-popover-msg-quote-scrolled-1-q1");
  const pop1 = app.layout("id:msg-quote-popover-msg-quote-scrolled-1-q1")!;
  expect(pop1).not.toBeNull();
  expect(pop1.width).toBeGreaterThanOrEqual(200);
  expect(pop1.height).toBeGreaterThan(40);
  expect(pop1.hidden).toBe(false);
  expect(pop1.clipped).toBe(false);
  expect(pop1.x).toBeGreaterThanOrEqual(0);
  expect(pop1.y).toBeGreaterThanOrEqual(0);
  expect(pop1.x + pop1.width).toBeLessThanOrEqual(1440);
  expect(pop1.y + pop1.height).toBeLessThanOrEqual(900);
  const pop1Joined = app.texts().join("\n");
  expect(pop1Joined).toContain("第一段引用");
  expect(pop1Joined).toContain("第二段引用");
  expect(pop1Joined).toContain("关键细节");

  // 3. Switch CenterStage tab (Chat -> Memory -> Chat) while popover was open -> auto-closes on hide and reopens on return hover (regression for HoverCard stall)
  await app.press("id:stage-tab-memory");
  await app.wait(120);
  expect(app.layout("id:msg-quote-popover-msg-quote-scrolled-1-q1")).toBeNull();

  await app.press("id:stage-tab-chat");
  await app.wait(280);
  await app.hover("id:msg-quote-pill-msg-quote-scrolled-1-q1");
  await app.waitFor("id:msg-quote-popover-msg-quote-scrolled-1-q1");
  const popAfterTab = app.layout("id:msg-quote-popover-msg-quote-scrolled-1-q1")!;
  expect(popAfterTab).not.toBeNull();
  expect(popAfterTab.hidden).toBe(false);
  expect(popAfterTab.clipped).toBe(false);

  // 4. Switch session (ANNA -> Agent -> ANNA) -> popover closes and reopens cleanly
  await app.press("id:subagent-r-1");
  await app.wait(260);
  expect(app.layout("id:msg-quote-popover-msg-quote-scrolled-1-q1")).toBeNull();

  await app.press("id:stage-breadcrumb-back-anna");
  await app.wait(260);
  await app.hover("id:msg-quote-pill-msg-quote-scrolled-1-q1");
  await app.waitFor("id:msg-quote-popover-msg-quote-scrolled-1-q1");
  expect(app.layout("id:msg-quote-popover-msg-quote-scrolled-1-q1")).not.toBeNull();

  // Move pointer away -> closes cleanly after closeDelay
  await app.hover("id:chat-stream-column");
  await app.wait(320);
  expect(app.layout("id:msg-quote-popover-msg-quote-scrolled-1-q1")).toBeNull();

  // 5. Composer quote capsule hover preview: right-click a Markdown AI message -> "Quote to chat" -> hover composer capsule
  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "msg-quote-md-src-1",
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "这是因为 **粗体重点** 与 `inlineCode()`\n\n- 列表条目 A",
      createdAt: Date.now() + 200,
    },
  });
  await app.wait(80);
  await app.rightClick("id:chat-msg-md-msg-quote-md-src-1");
  await app.wait(40);
  await app.press("id:ctx-msg-quote");
  await app.wait(60);
  expect(app.layout("id:composer-quotes-bar")).not.toBeNull();

  // Hover the composer quote preview text inside the capsule -> Markdown popover appears above composer
  await app.hover("id:composer-quotes-bar >> text:这是因为 粗体重点 与 inlineCode() 列表条目 A");
  await app.wait(180);
  expect(app.layout("id:composer-quotes-bar")).not.toBeNull();
  const composerPopoverText = app.texts().join("\n");
  expect(composerPopoverText).toContain("列表条目 A");
  expect(composerPopoverText).toContain("inlineCode()");
  expect(composerPopoverText).not.toContain("**粗体重点**");
  expect(composerPopoverText).not.toContain("`inlineCode()`");

  // Moving pointer into the popover keeps it open; clicking remove button dismisses quote & popover cleanly
  expect(app.layout("text:3 行 · 40 字")).not.toBeNull();
  await app.hover("text:列表条目 A >> nth=1");
  await app.wait(280);
  expect(app.layout("text:3 行 · 40 字")).not.toBeNull();

  await app.press("id:composer-quotes-bar >> role:button");
  await app.wait(60);
  expect(app.layout("id:composer-quotes-bar")).toBeNull();
  expect(app.layout("text:3 行 · 40 字")).toBeNull();
});
