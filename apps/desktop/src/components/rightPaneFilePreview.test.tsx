import { expect, open, test } from "nsh/test";
import { resolveFileViewerDisplayName } from "../client/localFs";
import { stepImageZoom } from "./RightPane";

const RPC_HOST = {
  host: {
    params: {},
    handlers: {
      "anna.rpc": null,
    },
  },
} as const;

function rpcPosts(app: Awaited<ReturnType<typeof open>>, method: string) {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
    .filter((d) => d.method === method);
}

test("RightPane file preview: clicking Markdown & anchored code links in replies opens reader with MD/source toggle, line badge & external open", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.host.send("anna.event", {
    seqId: 9801,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-right-preview-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd:
          "规范文档：[PROJECT_GOALS.md](file:///C:/workspace/project/docs/PROJECT_GOALS.md)\n\n核心实现：[env-isolator.ts](file:///C:/workspace/project/packages/daemon/env-isolator.ts#L10-L20)。",
        createdAt: Date.now(),
      },
    },
  });

  // 1. Clicking Markdown link opens RightPane MD reader (rendered view by default)
  const mdLinkId = "id:md-file-link-PROJECT_GOALS.md";
  expect(app.layout(mdLinkId)).not.toBeNull();
  await app.press(mdLinkId);

  expect(app.layout("id:right-md-pane")).not.toBeNull();
  expect(app.layout("id:native-md-viewer")).not.toBeNull();
  // C-157: File preview header renders ONLY the single circular back-to-briefing arrow (no duplicate back-to-files arrow)
  expect(app.layout("id:right-back-files-btn")).toBeNull();
  expect(app.layout("id:right-back-overview-btn")).not.toBeNull();
  expect(app.texts()).toContain("MD · PROJECT_GOALS.md");
  const mdReads = rpcPosts(app, "fs.readFile");
  expect(mdReads[mdReads.length - 1]?.params?.path).toBe(
    "C:\\workspace\\project\\docs\\PROJECT_GOALS.md",
  );

  // 2. Toggle Markdown reader to raw source view and back to rendered preview
  expect(app.layout("id:right-md-toggle-source-btn")).not.toBeNull();
  await app.press("id:right-md-toggle-source-btn");
  expect(app.layout("id:native-md-source-viewer")).not.toBeNull();
  await app.press("id:right-md-toggle-source-btn");
  expect(app.layout("id:native-md-viewer")).not.toBeNull();

  // 3. External open button on MD reader dispatches fs.openPath(mode: "open")
  await app.press("id:right-md-open-external-btn");
  const mdExtOpen = rpcPosts(app, "fs.openPath");
  expect(mdExtOpen[mdExtOpen.length - 1]?.params?.path).toBe(
    "C:\\workspace\\project\\docs\\PROJECT_GOALS.md",
  );
  expect(mdExtOpen[mdExtOpen.length - 1]?.params?.mode).toBe("open");

  // 4. Clicking code link with #L10-L20 opens RightPane Code reader with line range badge
  const codeLinkId = "id:md-file-link-env-isolator.ts";
  expect(app.layout(codeLinkId)).not.toBeNull();
  await app.press(codeLinkId);

  expect(app.layout("id:right-code-pane")).not.toBeNull();
  expect(app.layout("id:native-readonly-code-viewer")).not.toBeNull();
  // C-157: Code preview header also renders ONLY the single circular back-to-briefing arrow
  expect(app.layout("id:right-back-files-btn")).toBeNull();
  expect(app.layout("id:right-back-overview-btn")).not.toBeNull();
  expect(app.layout("id:right-code-line-badge")).not.toBeNull();
  expect(app.texts()).toContain("L10–L20");
  const codeReads = rpcPosts(app, "fs.readFile");
  expect(codeReads[codeReads.length - 1]?.params?.path).toBe(
    "C:\\workspace\\project\\packages\\daemon\\env-isolator.ts",
  );
  expect(codeReads[codeReads.length - 1]?.params?.line).toBe(10);
  expect(codeReads[codeReads.length - 1]?.params?.endLine).toBe(20);

  // 5. External open button on Code reader dispatches fs.openPath(mode: "open")
  await app.press("id:right-code-open-external-btn");
  const codeExtOpen = rpcPosts(app, "fs.openPath");
  expect(codeExtOpen[codeExtOpen.length - 1]?.params?.path).toBe(
    "C:\\workspace\\project\\packages\\daemon\\env-isolator.ts",
  );
  expect(codeExtOpen[codeExtOpen.length - 1]?.params?.mode).toBe("open");

  // 6. Right-clicking previewable link offers "在右栏打开阅读" alongside Reveal/Open/Copy
  await app.rightClick(codeLinkId);
  expect(app.layout("id:ctx-file-preview-right")).not.toBeNull();
  expect(app.layout("id:ctx-file-reveal")).not.toBeNull();
  expect(app.layout("id:ctx-file-open")).not.toBeNull();
  expect(app.layout("id:ctx-file-copy-path")).not.toBeNull();

  // 7. Clicking the single back-to-briefing arrow exits file preview cleanly back to Briefing
  await app.keyboard.press("escape");
  await app.press("id:right-back-overview-btn");
  expect(app.layout("id:right-code-pane")).toBeNull();
  expect(app.layout("id:right-back-files-btn")).toBeNull();
});

test("resolveFileViewerDisplayName resolves SKILL.md to explicit title, frontmatter name, or parent skill folder", () => {
  // Explicit non-generic title wins even when file basename is SKILL.md
  expect(
    resolveFileViewerDisplayName({
      path: "C:\\Users\\demo\\.agents\\skills\\agent-reach\\SKILL.md",
      explicitTitle: "Agent Reach Pro",
      fallbackName: "SKILL.md",
      content: "---\nname: agent-reach\n---\n# Body",
    }),
  ).toBe("Agent Reach Pro");

  // Frontmatter `name` resolves when no explicit title was provided (ignoring generic "SKILL.md")
  expect(
    resolveFileViewerDisplayName({
      path: "C:\\Users\\demo\\.agents\\skills\\my-dir\\SKILL.md",
      explicitTitle: "SKILL.md",
      fallbackName: "SKILL.md",
      content: "---\nname: Anatomy Builder\ndescription: Isometric diagrams\n---\n# Anatomy",
    }),
  ).toBe("Anatomy Builder");

  // Parent directory fallback works for both Windows & POSIX paths and is case-insensitive on skill.md
  expect(
    resolveFileViewerDisplayName({
      path: "C:\\Users\\demo\\.anna\\skills\\agent-reach\\SKILL.md",
    }),
  ).toBe("agent-reach");
  expect(
    resolveFileViewerDisplayName({
      path: "/Users/demo/.agents/skills/ace-studio-features/skill.md",
      explicitTitle: "skill.md",
    }),
  ).toBe("ace-studio-features");

  // Root-level SKILL.md without parent directory safely falls back to SKILL.md
  expect(
    resolveFileViewerDisplayName({
      path: "C:\\SKILL.md",
    }),
  ).toBe("SKILL.md");

  // Ordinary Markdown & code files keep their normal basename
  expect(
    resolveFileViewerDisplayName({
      path: "C:\\workspace\\project\\docs\\PROJECT_GOALS.md",
    }),
  ).toBe("PROJECT_GOALS.md");
});

test("RightPane reader displays real Skill name for SKILL.md links while keeping full path visible", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.host.send("anna.event", {
    seqId: 9802,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-right-preview-skill-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd:
          "技能 1：[SKILL.md](file:///C:/Users/demo/.agents/skills/agent-reach/SKILL.md)\n\n技能 2：[Anatomy Studio](file:///C:/Users/demo/.agents/skills/anatomy/SKILL.md)",
        createdAt: Date.now(),
      },
    },
  });

  // 1. Generic [SKILL.md](.../agent-reach/SKILL.md) resolves header to `MD · agent-reach` (not `MD · SKILL.md`)
  const genericSkillLink = "id:md-file-link-SKILL.md";
  expect(app.layout(genericSkillLink)).not.toBeNull();
  await app.press(genericSkillLink);

  expect(app.layout("id:right-md-pane")).not.toBeNull();
  expect(app.texts()).toContain("MD · agent-reach");
  expect(app.texts()).not.toContain("MD · SKILL.md");
  expect(app.texts()).toContain("C:\\Users\\demo\\.agents\\skills\\agent-reach\\SKILL.md");

  // 2. Named [Anatomy Studio](.../anatomy/SKILL.md) preserves explicit caller title `MD · Anatomy Studio`
  const namedSkillLink = "id:md-file-link-Anatomy_Studio";
  expect(app.layout(namedSkillLink)).not.toBeNull();
  await app.press(namedSkillLink);

  expect(app.texts()).toContain("MD · Anatomy Studio");
  expect(app.texts()).toContain("C:\\Users\\demo\\.agents\\skills\\anatomy\\SKILL.md");
});

test("C-165 P2-2: stepImageZoom steps cleanly across zoom presets and clamps bounds", () => {
  expect(stepImageZoom(1, -120)).toBe(1.5);
  expect(stepImageZoom(1.5, -120)).toBe(2);
  expect(stepImageZoom(2, -120)).toBe(2);
  expect(stepImageZoom(1, 120)).toBe(0.5);
  expect(stepImageZoom(0.5, 120)).toBe(0.5);
  expect(stepImageZoom(1, 0)).toBe(1);
});
