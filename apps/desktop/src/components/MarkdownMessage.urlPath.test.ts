import { expect, test } from "nsh/test";
import type { TextViewInline } from "nsh/base";
import { isRightPanePreviewableFile } from "../client/localFs";
import {
  buildEnrichedMarkdownDocument,
  findBareFileSpans,
  isLocalFileReference,
  parseLocalFileReference,
} from "./MarkdownMessage";
import { buildLineHighlightDecorations, formatLineAnchorBadge } from "./RightPane";

function collectInlines(nodes: TextViewInline[]): TextViewInline[] {
  const out: TextViewInline[] = [];
  for (const n of nodes) {
    out.push(n);
    if ("content" in n && Array.isArray(n.content)) {
      out.push(...collectInlines(n.content));
    }
  }
  return out;
}

test("isLocalFileReference rejects URL schemes (including single-letter X://) and accepts Windows/file:/// paths", () => {
  expect(isLocalFileReference("http://127.0.0.1:4173/")).toBe(false);
  expect(isLocalFileReference("https://example.com/a/b")).toBe(false);
  expect(isLocalFileReference("https://example.com/a/b.ts")).toBe(false);
  expect(isLocalFileReference("ws://127.0.0.1:48219/ws")).toBe(false);
  expect(isLocalFileReference("p://127.0.0.1")).toBe(false);
  expect(isLocalFileReference("c://foo/bar.ts")).toBe(false);

  expect(isLocalFileReference("file:///E:/a/b.ts")).toBe(true);
  expect(isLocalFileReference("C:\\Workspace\\test.ts")).toBe(true);
  expect(isLocalFileReference("C:\\foo\\bar.ts")).toBe(true);
  expect(isLocalFileReference("C:/workspace/project/apps/desktop/src/App.tsx")).toBe(true);
});

test("findBareFileSpans never splits http/https/ws/ftp URLs into Windows drive-letter paths", () => {
  expect(findBareFileSpans("本地预览服务运行于 http://127.0.0.1:4173/")).toEqual([]);
  expect(findBareFileSpans("Visit https://example.com/a/b and https://example.com/a/b.ts")).toEqual([]);
  expect(findBareFileSpans("Image URL https://example.com/assets/logo.png should stay intact")).toEqual([]);
  expect(findBareFileSpans("Socket ws://127.0.0.1:48219/ws or ftp://files.example.com/a.zip")).toEqual([]);
  expect(findBareFileSpans("Protocol p://127.0.0.1/test.ts is not a Windows drive path")).toEqual([]);

  // Even with resolveBareFile enabled, filenames inside URLs must not be hijacked
  const resolveBareFile = (name: string) => (name === "b.ts" ? "E:\\repo\\b.ts" : null);
  expect(findBareFileSpans("See https://example.com/a/b.ts", resolveBareFile)).toEqual([]);
});

test("findBareFileSpans recognizes file:/// URIs and real Windows paths accurately", () => {
  const fileUriSpans = findBareFileSpans("打开 file:///E:/a/b.ts 查看");
  expect(fileUriSpans.map((s) => s.raw)).toEqual(["file:///E:/a/b.ts"]);

  const winBackslash = findBareFileSpans("修改了 C:\\Workspace\\test.ts 和 C:\\foo\\bar.ts。");
  expect(winBackslash.map((s) => s.raw)).toEqual(["C:\\Workspace\\test.ts", "C:\\foo\\bar.ts"]);

  const winSlash = findBareFileSpans(
    "入口文件 (C:/workspace/project/apps/desktop/src/App.tsx)",
  );
  expect(winSlash.map((s) => s.raw)).toEqual([
    "C:/workspace/project/apps/desktop/src/App.tsx",
  ]);
});

test("buildEnrichedMarkdownDocument keeps web URLs intact while converting file:/// and Windows paths to fileLink chips", () => {
  const md = [
    "预览地址：http://127.0.0.1:4173/ 与 https://example.com/a/b",
    "以及 [官网](https://example.com/a/b) 和 `http://127.0.0.1:4173/`。",
    "本地文件：file:///E:/a/b.ts、C:\\Workspace\\test.ts、C:\\foo\\bar.ts 和 C:/workspace/project/apps/desktop/src/App.tsx。",
  ].join("\n\n");

  const { doc } = buildEnrichedMarkdownDocument(md);
  expect(doc.blocks.length).toBe(3);

  // Paragraph 1: bare web URLs must produce zero fileLink nodes and never contain split "p://127.0.0.1"
  const p1 = doc.blocks[0]!;
  expect(p1.type).toBe("paragraph");
  const p1All = collectInlines(p1.type === "paragraph" ? p1.content : []);
  const p1FileLinks = p1All.filter((n) => n.type === "custom" && n.name === "fileLink");
  expect(p1FileLinks.length).toBe(0);
  const p1JoinedText = p1All
    .filter((n): n is Extract<TextViewInline, { type: "text" }> => n.type === "text")
    .map((n) => n.text)
    .join("");
  expect(p1JoinedText).toContain("http://127.0.0.1:4173/");
  expect(p1JoinedText).toContain("https://example.com/a/b");

  // Paragraph 2: Markdown web link + inline code URL remain intact with zero fileLink nodes
  const p2 = doc.blocks[1]!;
  expect(p2.type).toBe("paragraph");
  const p2All = collectInlines(p2.type === "paragraph" ? p2.content : []);
  expect(p2All.filter((n) => n.type === "custom" && n.name === "fileLink").length).toBe(0);
  const webLink = p2All.find((n) => n.type === "link");
  expect(webLink?.type === "link" ? webLink.url : "").toBe("https://example.com/a/b");
  const inlineCode = p2All.find((n) => n.type === "code");
  expect(inlineCode?.type === "code" ? inlineCode.code : "").toBe("http://127.0.0.1:4173/");

  // Paragraph 3: file:/// and Windows paths become fileLink chips with normalized Windows paths
  const p3 = doc.blocks[2]!;
  expect(p3.type).toBe("paragraph");
  const p3All = collectInlines(p3.type === "paragraph" ? p3.content : []);
  const p3FileLinks = p3All.filter(
    (n): n is Extract<TextViewInline, { type: "custom" }> => n.type === "custom" && n.name === "fileLink",
  );
  expect(p3FileLinks.map((n) => n.attributes?.path)).toEqual([
    "E:\\a\\b.ts",
    "C:\\Workspace\\test.ts",
    "C:\\foo\\bar.ts",
    "C:\\workspace\\project\\apps\\desktop\\src\\App.tsx",
  ]);
});

test("parseLocalFileReference extracts file:// paths, #L line ranges, :line:col anchors, and preserves # in dir names", () => {
  expect(parseLocalFileReference("file:///E:/Repo/src/App.tsx#L12-L34")).toEqual({
    path: "E:\\Repo\\src\\App.tsx",
    line: 12,
    endLine: 34,
    fragment: "L12-L34",
  });

  expect(parseLocalFileReference("file:///E:/Repo/src/App.tsx#L12")).toEqual({
    path: "E:\\Repo\\src\\App.tsx",
    line: 12,
    fragment: "L12",
  });

  expect(parseLocalFileReference("file:///E:/Repo/src/App.tsx#L12C5-L18C9")).toEqual({
    path: "E:\\Repo\\src\\App.tsx",
    line: 12,
    endLine: 18,
    column: 5,
    fragment: "L12C5-L18C9",
  });

  expect(parseLocalFileReference("file:///E:/Repo/docs/GUIDE.md#getting-started")).toEqual({
    path: "E:\\Repo\\docs\\GUIDE.md",
    fragment: "getting-started",
  });

  expect(parseLocalFileReference("file:///E:/dir%20a/file%231.ts#L5")).toEqual({
    path: "E:\\dir a\\file#1.ts",
    line: 5,
    fragment: "L5",
  });

  expect(parseLocalFileReference("E:\\Repo\\src\\App.tsx:42:8")).toEqual({
    path: "E:\\Repo\\src\\App.tsx",
    line: 42,
    column: 8,
  });

  expect(parseLocalFileReference("E:\\Repo\\src\\App.tsx:42-50")).toEqual({
    path: "E:\\Repo\\src\\App.tsx",
    line: 42,
    endLine: 50,
  });

  expect(parseLocalFileReference("apps/desktop/src/App.tsx:15", "C:\\Workspace\\anna")).toEqual({
    path: "C:\\Workspace\\anna\\apps\\desktop\\src\\App.tsx",
    line: 15,
  });

  // Must NOT truncate Windows paths containing `#` in a directory segment
  expect(parseLocalFileReference("E:\\C#\\project\\Program.cs")).toEqual({
    path: "E:\\C#\\project\\Program.cs",
  });
});

test("isRightPanePreviewableFile selects code/text/Markdown and excludes images, HTML, and binaries", () => {
  expect(isRightPanePreviewableFile("E:\\Repo\\README.md")).toBe(true);
  expect(isRightPanePreviewableFile("E:\\Repo\\src\\App.tsx")).toBe(true);
  expect(isRightPanePreviewableFile("E:\\Repo\\notes.txt")).toBe(true);
  expect(isRightPanePreviewableFile("E:\\Repo\\schema.sql")).toBe(true);
  expect(isRightPanePreviewableFile("E:\\Repo\\Dockerfile")).toBe(true);
  expect(isRightPanePreviewableFile("E:\\Repo\\.gitignore")).toBe(true);

  expect(isRightPanePreviewableFile("E:\\Repo\\demo\\preview.html")).toBe(false);
  expect(isRightPanePreviewableFile("E:\\Repo\\assets\\icon.png")).toBe(false);
  expect(isRightPanePreviewableFile("E:\\Repo\\report.pdf")).toBe(false);
  expect(isRightPanePreviewableFile("E:\\Repo\\bundle.zip")).toBe(false);
});

test("buildEnrichedMarkdownDocument preserves line & endLine attributes on fileLink nodes", () => {
  const md =
    "详见 [RightPane.tsx](file:///E:/Repo/RightPane.tsx#L10-L24) 和 E:\\Repo\\src\\index.ts:88。";
  const { doc } = buildEnrichedMarkdownDocument(md);
  const p = doc.blocks[0]!;
  expect(p.type).toBe("paragraph");
  const all = collectInlines(p.type === "paragraph" ? p.content : []);
  const fileLinks = all.filter(
    (n): n is Extract<TextViewInline, { type: "custom" }> =>
      n.type === "custom" && n.name === "fileLink",
  );
  expect(fileLinks.length).toBe(2);
  expect(fileLinks[0]?.attributes?.path).toBe("E:\\Repo\\RightPane.tsx");
  expect(fileLinks[0]?.attributes?.line).toBe("10");
  expect(fileLinks[0]?.attributes?.endLine).toBe("24");
  expect(fileLinks[1]?.attributes?.path).toBe("E:\\Repo\\src\\index.ts");
  expect(fileLinks[1]?.attributes?.line).toBe("88");
});

test("formatLineAnchorBadge & buildLineHighlightDecorations clamp ranges accurately", () => {
  expect(formatLineAnchorBadge(undefined)).toBeNull();
  expect(formatLineAnchorBadge(0)).toBeNull();
  expect(formatLineAnchorBadge(12)).toBe("L12");
  expect(formatLineAnchorBadge(12, 12)).toBe("L12");
  expect(formatLineAnchorBadge(12, 24)).toBe("L12–L24");

  const sample = "line1\nline2\nline3\nline4";
  const decos = buildLineHighlightDecorations(sample, 2, 10, {
    accentTint: "rgba(136,192,208,0.12)",
    accentBar: "#88C0D0",
  });
  expect(decos.length).toBe(1);
  expect(decos[0]?.range.start).toEqual({ line: 1, column: 0 });
  expect(decos[0]?.range.end).toEqual({ line: 3, column: 5 });
  expect(
    buildLineHighlightDecorations(sample, undefined, undefined, {
      accentTint: "rgba(136,192,208,0.12)",
      accentBar: "#88C0D0",
    }),
  ).toEqual([]);
});
