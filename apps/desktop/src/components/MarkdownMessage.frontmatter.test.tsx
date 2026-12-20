import { expect, open, test } from "nsh/test";
import type { TextViewBlock, TextViewInline } from "nsh/base";
import {
  buildEnrichedMarkdownDocument,
  buildFrontmatterInlineDocument,
  clearEnrichedMarkdownCache,
  extractMarkdownFrontmatter,
} from "./MarkdownMessage";

const ACE_SKILL_MD = [
  "---",
  "name: ace-studio-workflows",
  'description: "Recommended end-to-end workflows in ACE Studio — the order to run features in, which feature to reach for at each step. Load whenever the user says \'write me a song\'. Pair with `ace-studio-features` for what each feature does."',
  "---",
  "",
  "# ACE Studio workflows",
  "",
  "When the user wants a whole song generated, use **Inspire Me**.",
].join("\r\n");

const AGENT_REACH_SKILL_MD = [
  "---",
  "name: agent-reach",
  "description: >",
  "  只读读取各平台内容：搜索、读帖、看评论、取字幕、查行情和职位。",
  "  Use when 用户提到或贴出链接：小红书、B站、Twitter/X、GitHub。",
  "  公开内容优先用 Agent 自带工具，Reach 补缺口。",
  "tags: [search, social, \"web reader\"]",
  "metadata:",
  "  homepage: https://github.com/Panniantong/Agent-Reach",
  '  version: "1.6.1"',
  "---",
  "",
  "# Agent Reach",
  "",
  "一个命令读所有平台：`agent-reach`。",
].join("\n");

function collectInlineCodes(blocks: readonly TextViewBlock[]): string[] {
  const out: string[] = [];
  const walkInlines = (nodes: readonly TextViewInline[]) => {
    for (const n of nodes) {
      if (n.type === "code") out.push(n.code);
      else if ("content" in n && Array.isArray(n.content)) walkInlines(n.content);
    }
  };
  for (const b of blocks) {
    if (b.type === "paragraph" || b.type === "heading") {
      walkInlines(b.content);
    }
  }
  return out;
}

test("extractMarkdownFrontmatter parses quoted SKILL.md frontmatter (CRLF) and prevents Setext H2 misparsing", () => {
  const res = extractMarkdownFrontmatter(ACE_SKILL_MD);
  expect(res.frontmatter).not.toBeNull();
  expect(res.frontmatter!.entries).toEqual([
    { key: "name", value: { kind: "scalar", value: "ace-studio-workflows" } },
    {
      key: "description",
      value: {
        kind: "scalar",
        value:
          "Recommended end-to-end workflows in ACE Studio — the order to run features in, which feature to reach for at each step. Load whenever the user says 'write me a song'. Pair with `ace-studio-features` for what each feature does.",
      },
    },
  ]);
  expect(res.body.trimStart().startsWith("# ACE Studio workflows")).toBe(true);

  clearEnrichedMarkdownCache();
  const { doc, frontmatter } = buildEnrichedMarkdownDocument(ACE_SKILL_MD);
  expect(frontmatter).not.toBeNull();
  // First block in Markdown body must be H1 `# ACE Studio workflows`, NOT a Setext H2 from `---`
  expect(doc.blocks.length).toBeGreaterThanOrEqual(2);
  const firstBlock = doc.blocks[0]!;
  expect(firstBlock.type).toBe("heading");
  if (firstBlock.type === "heading") {
    expect(firstBlock.level).toBe(1);
  }
  const hasH2FromFrontmatter = doc.blocks.some(
    (b) =>
      b.type === "heading" &&
      b.level === 2 &&
      JSON.stringify(b).includes("ace-studio-workflows"),
  );
  expect(hasH2FromFrontmatter).toBe(false);
});

test("extractMarkdownFrontmatter parses folded (>), literal (|), escapes, nested maps, and inline/block arrays", () => {
  const res = extractMarkdownFrontmatter(AGENT_REACH_SKILL_MD);
  expect(res.frontmatter).not.toBeNull();
  expect(res.frontmatter!.entries).toEqual([
    { key: "name", value: { kind: "scalar", value: "agent-reach" } },
    {
      key: "description",
      value: {
        kind: "scalar",
        value:
          "只读读取各平台内容：搜索、读帖、看评论、取字幕、查行情和职位。 Use when 用户提到或贴出链接：小红书、B站、Twitter/X、GitHub。 公开内容优先用 Agent 自带工具，Reach 补缺口。",
      },
    },
    { key: "tags", value: { kind: "list", items: ["search", "social", "web reader"] } },
    {
      key: "metadata",
      value: {
        kind: "map",
        entries: [
          {
            key: "homepage",
            value: { kind: "scalar", value: "https://github.com/Panniantong/Agent-Reach" },
          },
          { key: "version", value: { kind: "scalar", value: "1.6.1" } },
        ],
      },
    },
  ]);

  const richYaml = [
    "\uFEFF---",
    '# Leading comment ignored',
    'title: "Quoted \\"Hero\\" \\\\ Path"',
    "subtitle: 'It''s clean'",
    "summary: Plain line one",
    "  continuation line two # inline comment stripped",
    "notes: |-",
    "  Line A",
    "  Line B",
    "items:",
    "  - first",
    '  - "second item"',
    "inline_meta: { owner: anna, rev: 3 }",
    "anchor_url: https://example.com/docs#section",
    "---",
    "",
    "Body paragraph.",
  ].join("\n");

  const rich = extractMarkdownFrontmatter(richYaml);
  expect(rich.frontmatter).not.toBeNull();
  expect(rich.frontmatter!.entries).toEqual([
    { key: "title", value: { kind: "scalar", value: 'Quoted "Hero" \\ Path' } },
    { key: "subtitle", value: { kind: "scalar", value: "It's clean" } },
    {
      key: "summary",
      value: { kind: "scalar", value: "Plain line one continuation line two" },
    },
    { key: "notes", value: { kind: "scalar", value: "Line A\nLine B" } },
    { key: "items", value: { kind: "list", items: ["first", "second item"] } },
    {
      key: "inline_meta",
      value: {
        kind: "map",
        entries: [
          { key: "owner", value: { kind: "scalar", value: "anna" } },
          { key: "rev", value: { kind: "scalar", value: "3" } },
        ],
      },
    },
    {
      key: "anchor_url",
      value: { kind: "scalar", value: "https://example.com/docs#section" },
    },
  ]);
  expect(rich.body.trim()).toBe("Body paragraph.");
});

test("extractMarkdownFrontmatter never misclassifies ordinary horizontal rules (---) or prose blocks", () => {
  // 1. Mid-document horizontal rule `---`
  const withHr = "# Section 1\n\nIntro paragraph.\n\n---\n\n## Section 2";
  const hrRes = extractMarkdownFrontmatter(withHr);
  expect(hrRes.frontmatter).toBeNull();
  expect(hrRes.body).toBe(withHr);
  const { doc: hrDoc, frontmatter: hrFm } = buildEnrichedMarkdownDocument(withHr);
  expect(hrFm).toBeNull();
  expect(hrDoc.blocks.some((b) => b.type === "rule")).toBe(true);

  // 2. Leading `---` enclosing prose without valid YAML key: value structure
  const proseBetweenHrs = "---\n\nJust an opening quote between rules.\n\n---\n\nMain body.";
  expect(extractMarkdownFrontmatter(proseBetweenHrs).frontmatter).toBeNull();

  // 3. Leading `---` with mixed unindented prose + colon line
  const mixedProse = "---\nname: looks-valid\nThis plain sentence invalidates the YAML block\n---\nBody";
  expect(extractMarkdownFrontmatter(mixedProse).frontmatter).toBeNull();

  // 4. Empty or comment-only `--- ... ---`
  expect(extractMarkdownFrontmatter("---\n\n---\n# Title").frontmatter).toBeNull();
  expect(extractMarkdownFrontmatter("---\n# Only a comment\n---\n# Title").frontmatter).toBeNull();

  // 5. Frontmatter-only document yields empty body blocks cleanly
  const fmOnly = buildEnrichedMarkdownDocument("---\nname: solo-skill\n---");
  expect(fmOnly.frontmatter?.entries).toEqual([
    { key: "name", value: { kind: "scalar", value: "solo-skill" } },
  ]);
  expect(fmOnly.doc.blocks).toEqual([]);
});

test("buildFrontmatterInlineDocument highlights inline backtick code spans without touching plain text", () => {
  expect(buildFrontmatterInlineDocument("Plain description without code")).toBeNull();

  const doc = buildFrontmatterInlineDocument(
    "Pair with `ace-studio-features` and `ace-studio-audio-plugins`.",
  );
  expect(doc).not.toBeNull();
  expect(collectInlineCodes(doc!.blocks)).toEqual([
    "ace-studio-features",
    "ace-studio-audio-plugins",
  ]);
});

test("UI: MarkdownMessage renders YAML Frontmatter as a refined properties card above body (quoted, folded, nested map, tags) while keeping ordinary --- rules intact", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // 1. Quoted SKILL.md frontmatter (ace-studio-workflows style)
  await app.host.send("anna.event", {
    seqId: 9951,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-fm-ui-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: ACE_SKILL_MD,
        createdAt: Date.now(),
      },
    },
  });

  const fmCard = app.layout("id:md-frontmatter-card");
  expect(fmCard).not.toBeNull();
  expect(fmCard!.height).toBeGreaterThan(24);
  expect(app.layout("id:md-frontmatter-key-name")).not.toBeNull();
  expect(app.layout("id:md-frontmatter-val-name")).not.toBeNull();
  expect(app.layout("id:md-frontmatter-key-description")).not.toBeNull();
  expect(app.layout("id:md-frontmatter-val-description")).not.toBeNull();

  const texts1 = app.texts();
  expect(texts1).toContain("name");
  expect(texts1).toContain("ace-studio-workflows");
  expect(texts1).toContain("description");
  expect(texts1.some((t) => t.includes("ACE Studio workflows"))).toBe(true);
  // Outer YAML quotes must be stripped cleanly
  expect(texts1.some((t) => t.startsWith('"Recommended end-to-end'))).toBe(false);

  // 2. Folded `>` + nested `metadata:` + inline `tags:` array (agent-reach style)
  await app.host.send("anna.event", {
    seqId: 9952,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-fm-ui-2",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: AGENT_REACH_SKILL_MD,
        createdAt: Date.now() + 10,
      },
    },
  });

  expect(app.layout("id:md-frontmatter-row-metadata")).not.toBeNull();
  expect(app.layout("id:md-frontmatter-key-homepage")).not.toBeNull();
  expect(app.layout("id:md-frontmatter-key-version")).not.toBeNull();
  expect(app.layout("id:md-frontmatter-tag-tags-0")).not.toBeNull();
  expect(app.layout("id:md-frontmatter-tag-tags-2")).not.toBeNull();

  const texts2 = app.texts();
  expect(texts2).toContain("agent-reach");
  expect(texts2).toContain("1.6.1");
  expect(texts2).toContain("web reader");
  expect(texts2).toContain("https://github.com/Panniantong/Agent-Reach");

  // Clicking a frontmatter URL value opens it externally via openUrl
  await app.press("text:https://github.com/Panniantong/Agent-Reach");
  expect(app.openedUrls()).toContain("https://github.com/Panniantong/Agent-Reach");
});

test("UI: ordinary Markdown horizontal rules (---) never render a Frontmatter card", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  await app.host.send("anna.event", {
    seqId: 9960,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-hr-only-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "# 章节一\n\n普通正文内容。\n\n---\n\n## 章节二\n\n分隔线后正文。",
        createdAt: Date.now(),
      },
    },
  });

  expect(app.layout("id:md-frontmatter-card")).toBeNull();
  const texts = app.texts();
  expect(texts.some((t) => t.includes("章节一"))).toBe(true);
  expect(texts.some((t) => t.includes("章节二"))).toBe(true);
});
