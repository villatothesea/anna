import { expect, open, test } from "nsh/test";
import type { TextStyle } from "nsh";
import type { TextViewInline } from "nsh/base";
import { isHtmlFilePath } from "../client/localFs";
import { getThemePalette, NORD_DARK, NORD_LIGHT } from "../theme/nord";
import {
  buildEnrichedMarkdownDocument,
  buildFileLinkStyles,
  buildMarkdownTextViewStyles,
  buildWebLinkChipStyles,
  createSelectionSnapshotTracker,
  dispatchMarkdownLinkAction,
  openExternalWebUrl,
  resolveFileChipClickAction,
  resolveMarkdownLinkAction,
} from "./MarkdownMessage";
import {
  matchPluginFileAssociation,
  validatePluginManifest,
  type AnnaPluginManifest,
} from "../../../../packages/shared/src/plugin-protocol";
import { createPluginHost, routeFileToAssociatedPlugin } from "../plugins/host";
import type { AnnaPlugin } from "../plugins/sdk/types";
import { formatCompactRelativeAge } from "./BriefingBoard";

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

test("buildMarkdownTextViewStyles & buildFileLinkStyles apply underline + pointer cursor in both themes", () => {
  for (const palette of [NORD_DARK, NORD_LIGHT]) {
    const tvLink = buildMarkdownTextViewStyles(palette).link as TextStyle | undefined;
    expect(tvLink?.textDecorationLine).toBe("underline");
    expect(tvLink?.cursor).toBe("pointer");

    const fileStyles = buildFileLinkStyles(palette);
    expect(fileStyles.container.cursor).toBe("pointer");
    expect(fileStyles.text.cursor).toBe("pointer");
    expect(fileStyles.text.textDecorationLine).toBe("underline");
  }
});

test("buildEnrichedMarkdownDocument keeps Markdown & bare http/https URLs as native TextView link nodes", () => {
  const md =
    "参考 [官方文档](https://example.com/docs) 与裸链接 http://127.0.0.1:4173/preview 以及 https://github.com/org/repo。";
  const { doc } = buildEnrichedMarkdownDocument(md);
  const p = doc.blocks[0]!;
  expect(p.type).toBe("paragraph");
  const all = collectInlines(p.type === "paragraph" ? p.content : []);
  const webLinks = all.filter(
    (n): n is Extract<TextViewInline, { type: "link" }> => n.type === "link",
  );
  expect(webLinks.map((n) => n.url)).toEqual([
    "https://example.com/docs",
    "http://127.0.0.1:4173/preview",
    "https://github.com/org/repo",
  ]);
});

test("openExternalWebUrl opens valid http/https/mailto URLs and rejects unsafe schemes", async () => {
  const opened: string[] = [];
  const fakeOpener = async (url: string) => {
    opened.push(url);
    return { opened: true };
  };

  expect(await openExternalWebUrl("https://example.com/a", fakeOpener)).toBe(true);
  expect(await openExternalWebUrl("  http://127.0.0.1:4173/  ", fakeOpener)).toBe(true);
  expect(await openExternalWebUrl("mailto:hi@example.com", fakeOpener)).toBe(true);
  expect(await openExternalWebUrl("javascript:alert(1)", fakeOpener)).toBe(false);
  expect(await openExternalWebUrl("file:///E:/a.ts", fakeOpener)).toBe(false);
  expect(opened).toEqual([
    "https://example.com/a",
    "http://127.0.0.1:4173/",
    "mailto:hi@example.com",
  ]);

  expect(
    await openExternalWebUrl("https://example.com/fail", async () => ({ opened: false })),
  ).toBe(false);
});

test("SelectionSnapshotTracker suppresses link press during/after drag selection and restores normal clicks once cleared", () => {
  const tracker = createSelectionSnapshotTracker(350, 250);

  // Idle: ordinary clicks are allowed
  expect(tracker.shouldSuppressLinkPress(1000)).toBe(false);

  // Active drag selection: link press must be suppressed
  tracker.update("选中的文字", 1100, true);
  expect(tracker.shouldSuppressLinkPress(1120)).toBe(true);

  // Mouse up after drag selection: selection still active -> still suppressed
  tracker.update("选中的文字", 1200, false);
  expect(tracker.shouldSuppressLinkPress(1250)).toBe(true);
  expect(tracker.snapshot(1250)).toBe("选中的文字");

  // Selection cleared immediately after drag -> within 250ms drag-suppress window still suppressed
  tracker.update("", 1260, false);
  expect(tracker.shouldSuppressLinkPress(1350)).toBe(true);
  // Grace snapshot still available for right-click context menu within 350ms
  expect(tracker.snapshot(1350)).toBe("选中的文字");

  // After drag-suppress window elapses, normal clicks work again
  expect(tracker.shouldSuppressLinkPress(1500)).toBe(false);
});

test("isHtmlFilePath accurately distinguishes local .html/.htm files from code, Markdown, images, and binaries", () => {
  expect(isHtmlFilePath("C:\\workspace\\project\\docs\\brand\\mathfield-logo\\index.html")).toBe(true);
  expect(isHtmlFilePath("file:///C:/workspace/project/docs/brand/mathfield-logo/index.html")).toBe(true);
  expect(isHtmlFilePath("file:///E:/docs/page.htm#hero")).toBe(true);
  expect(isHtmlFilePath("E:\\docs\\PREVIEW.HTML?v=1#top")).toBe(true);
  expect(isHtmlFilePath("E:\\docs\\index.html:12")).toBe(true);

  expect(isHtmlFilePath("E:\\Repo\\src\\annaClient.ts")).toBe(false);
  expect(isHtmlFilePath("E:\\Repo\\README.md")).toBe(false);
  expect(isHtmlFilePath("E:\\Repo\\assets\\logo.png")).toBe(false);
  expect(isHtmlFilePath("E:\\Repo\\report.pdf")).toBe(false);
  expect(isHtmlFilePath("")).toBe(false);
});

test("resolveMarkdownLinkAction & dispatchMarkdownLinkAction route .html/.htm to browser, code/md to RightPane, images to lightbox, and http(s) to external browser", () => {
  const calls: Array<{ handler: string; target: string }> = [];
  const handlers = {
    openImage: (path: string) => {
      calls.push({ handler: "image", target: path });
    },
    openHtmlInBrowser: (path: string) => {
      calls.push({ handler: "browser_file", target: path });
    },
    openRightPane: (path: string) => {
      calls.push({ handler: "right_pane", target: path });
    },
    openLocalFile: (path: string) => {
      calls.push({ handler: "local_file", target: path });
    },
    openExternalUrl: (url: string) => {
      calls.push({ handler: "external_url", target: url });
    },
  };

  // 1. Local .html & .htm (both file:/// URI and bare Windows path chips) -> browser_file
  dispatchMarkdownLinkAction(
    resolveMarkdownLinkAction("file:///C:/workspace/project/docs/brand/mathfield-logo/index.html"),
    handlers,
  );
  dispatchMarkdownLinkAction(
    resolveFileChipClickAction({
      path: "C:\\workspace\\project\\docs\\brand\\mathfield-logo\\index.htm",
      label: "index.htm",
    }),
    handlers,
  );

  // 2. Ordinary code & Markdown files -> right_pane (unchanged)
  dispatchMarkdownLinkAction(
    resolveMarkdownLinkAction("file:///E:/Repo/src/annaClient.ts#L10-L20"),
    handlers,
  );
  dispatchMarkdownLinkAction(
    resolveFileChipClickAction({ path: "E:\\Repo\\README.md", label: "README.md" }),
    handlers,
  );

  // 3. Local images -> image lightbox; non-HTML non-code local files -> local_file
  dispatchMarkdownLinkAction(
    resolveMarkdownLinkAction("file:///E:/Repo/assets/logo.png"),
    handlers,
  );
  dispatchMarkdownLinkAction(
    resolveFileChipClickAction({ path: "E:\\Repo\\manual.pdf", label: "manual.pdf" }),
    handlers,
  );

  // 4. Web links -> external_url; unsafe schemes -> ignored
  dispatchMarkdownLinkAction(resolveMarkdownLinkAction("https://example.com/docs/index.html"), handlers);
  dispatchMarkdownLinkAction(resolveMarkdownLinkAction("http://127.0.0.1:4173/app"), handlers);
  dispatchMarkdownLinkAction(resolveMarkdownLinkAction("javascript:alert(1)"), handlers);

  expect(calls).toEqual([
    {
      handler: "browser_file",
      target: "C:\\workspace\\project\\docs\\brand\\mathfield-logo\\index.html",
    },
    {
      handler: "browser_file",
      target: "C:\\workspace\\project\\docs\\brand\\mathfield-logo\\index.htm",
    },
    { handler: "right_pane", target: "E:\\Repo\\src\\annaClient.ts" },
    { handler: "right_pane", target: "E:\\Repo\\README.md" },
    { handler: "image", target: "E:\\Repo\\assets\\logo.png" },
    { handler: "local_file", target: "E:\\Repo\\manual.pdf" },
    { handler: "external_url", target: "https://example.com/docs/index.html" },
    { handler: "external_url", target: "http://127.0.0.1:4173/app" },
  ]);
});

test("buildEnrichedMarkdownDocument keeps web links whose label matches a workspace filename (e.g. [index.html](https://...)) as web links", () => {
  const { doc } = buildEnrichedMarkdownDocument(
    "在线预览 [index.html](https://example.com/index.html) 与本地 [index.html](file:///E:/Repo/index.html)",
    {
      resolveBareFile: (name) => (name === "index.html" ? "E:\\Repo\\index.html" : null),
    },
  );
  const p = doc.blocks[0]!;
  expect(p.type).toBe("paragraph");
  const all = collectInlines(p.type === "paragraph" ? p.content : []);
  const webLinks = all.filter(
    (n): n is Extract<TextViewInline, { type: "link" }> => n.type === "link",
  );
  const fileLinks = all.filter(
    (n): n is Extract<TextViewInline, { type: "custom" }> => n.type === "custom" && n.name === "fileLink",
  );
  expect(webLinks.map((n) => n.url)).toEqual(["https://example.com/index.html"]);
  expect(fileLinks.map((n) => n.attributes?.path)).toEqual(["E:\\Repo\\index.html"]);
});

test("UI: clicking Markdown & bare http/https links opens OS default browser via openUrl, local .html/.htm dispatches browser open without RightPane, while code file:// still opens RightPane", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });
  const fsOpenCalls = () =>
    app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
      .filter((r) => r.method === "fs.openPath");

  await app.host.send("anna.event", {
    seqId: 9920,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-web-link-ui-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd:
          "[DocsSite](https://example.com/docs)\n\nhttp://127.0.0.1:4173/app\n\n[index.html](file:///C:/workspace/project/docs/brand/mathfield-logo/index.html)\n\n[legacy.htm](file:///C:/workspace/project/docs/legacy.htm)\n\n裸路径：C:\\workspace\\project\\docs\\report.html\n\n[annaClient.ts](file:///E:/Repo/src/annaClient.ts)",
        createdAt: Date.now(),
      },
    },
  });

  await app.press("DocsSite");
  await app.press("text:http://127.0.0.1:4173/app");
  expect(app.openedUrls()).toContain("https://example.com/docs");
  expect(app.openedUrls()).toContain("http://127.0.0.1:4173/app");

  // Local .html / .htm links (file:/// Markdown links & bare path chip) -> fs.openPath(mode: "browser"), NOT RightPane
  const openedCountBeforeHtml = app.openedUrls().length;
  await app.press("id:md-file-link-index.html");
  expect(fsOpenCalls().at(-1)?.params).toEqual({
    path: "C:\\workspace\\project\\docs\\brand\\mathfield-logo\\index.html",
    mode: "browser",
  });
  expect(app.layout("id:right-code-pane")).toBeNull();

  await app.press("id:md-file-link-legacy.htm");
  expect(fsOpenCalls().at(-1)?.params).toEqual({
    path: "C:\\workspace\\project\\docs\\legacy.htm",
    mode: "browser",
  });
  expect(app.layout("id:right-code-pane")).toBeNull();

  await app.press("id:md-file-link-C_workspace_project_docs_report.html");
  expect(fsOpenCalls().at(-1)?.params).toEqual({
    path: "C:\\workspace\\project\\docs\\report.html",
    mode: "browser",
  });
  expect(app.layout("id:right-code-pane")).toBeNull();
  expect(app.openedUrls().length).toBe(openedCountBeforeHtml);

  // Ordinary code file (.ts) still opens RightPane code viewer
  const fileLinkTextId = "id:md-file-link-text-annaClient.ts";
  await app.press(fileLinkTextId);
  expect(app.openedUrls().length).toBe(openedCountBeforeHtml);
  expect(app.layout("id:right-code-pane")).not.toBeNull();
});

test("formatCompactRelativeAge formats <1m, minutes, exact/mixed hours, and exact/mixed days accurately", () => {
  const now = 1_800_000_000_000;
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  expect(formatCompactRelativeAge(undefined, now)).toBe("");
  expect(formatCompactRelativeAge(null, now)).toBe("");
  expect(formatCompactRelativeAge(0, now)).toBe("");
  expect(formatCompactRelativeAge(now + 10_000, now)).toBe("<1m");
  expect(formatCompactRelativeAge(now, now)).toBe("<1m");
  expect(formatCompactRelativeAge(now - 59_999, now)).toBe("<1m");
  expect(formatCompactRelativeAge(now - 1 * MIN, now)).toBe("1m");
  expect(formatCompactRelativeAge(now - 18 * MIN, now)).toBe("18m");
  expect(formatCompactRelativeAge(now - 59 * MIN, now)).toBe("59m");
  expect(formatCompactRelativeAge(now - 1 * HOUR, now)).toBe("1h");
  expect(formatCompactRelativeAge(now - (1 * HOUR + 3 * MIN), now)).toBe("1h3m");
  expect(formatCompactRelativeAge(now - (12 * HOUR + 45 * MIN), now)).toBe("12h45m");
  expect(formatCompactRelativeAge(now - 1 * DAY, now)).toBe("1d");
  expect(formatCompactRelativeAge(now - (1 * DAY + 2 * HOUR), now)).toBe("1d2h");
  expect(formatCompactRelativeAge(now - (1 * DAY + 4 * HOUR + 30 * MIN), now)).toBe("1d4h");
});

test("buildMarkdownTextViewStyles keeps tableGrid borderRadius fixed at 0 regardless of global corner radius", () => {
  const palettes = [
    getThemePalette("dark", "nord", "frost", 0),
    getThemePalette("dark", "nord", "frost", 6),
    getThemePalette("dark", "nord", "frost", 12),
    getThemePalette("light", "nord", "frost", 16),
  ];
  for (const palette of palettes) {
    for (const surface of ["default", "bubble", "compact"] as const) {
      const styles = buildMarkdownTextViewStyles(palette, surface);
      const tableGrid = styles.tableGrid as TextStyle | undefined;
      const table = styles.table as TextStyle | undefined;
      const tableScroll = styles.tableScroll as TextStyle | undefined;
      const alert = styles.alert as TextStyle | undefined;

      expect(tableGrid?.borderRadius).toBe(0);
      expect(table?.borderRadius ?? 0).toBe(0);
      expect(tableScroll?.borderRadius ?? 0).toBe(0);
      expect(alert?.borderRadius).toBe(palette.radius.md);
    }
  }
});

test("C-151: WebLinkTitleChip enforces pointer cursor on both container and text across all surfaces", () => {
  for (const palette of [NORD_DARK, NORD_LIGHT]) {
    for (const surface of ["default", "bubble", "compact"] as const) {
      const styles = buildWebLinkChipStyles(palette, surface);
      expect(styles.container.cursor).toBe("pointer");
      expect(styles.text.cursor).toBe("pointer");
    }
  }
});

test("C-151: Plugin fileAssociations (.amf -> anna.mathlab openFile) routes FileLinkChip clicks to right-pane plugin instead of plain text viewer", async () => {
  const mathlabManifest: AnnaPluginManifest = {
    hostApp: "anna",
    id: "anna.mathlab",
    name: "MathLab",
    version: "1.0.0",
    protocol: 1,
    icon: { kind: "builtin", name: "chart" },
    description: "Interactive math lab",
    capabilities: ["bus", "canvas"],
    entry: { kind: "builtin" },
    fileAssociations: [
      {
        extension: ".amf",
        label: "ANNA Math File",
        openCommand: "openFile",
      },
    ],
  };
  expect(validatePluginManifest(mathlabManifest, { requireHostApp: true }).ok).toBe(true);

  const match = matchPluginFileAssociation("E:\\docs\\lesson.amf", [
    { manifest: mathlabManifest, enabled: true },
  ]);
  expect(match).toEqual({
    pluginId: "anna.mathlab",
    extension: ".amf",
    openCommand: "openFile",
    label: "ANNA Math File",
  });

  // Disabled plugin must NOT capture the file
  expect(
    matchPluginFileAssociation("E:\\docs\\lesson.amf", [
      { manifest: mathlabManifest, enabled: false },
    ]),
  ).toBeNull();

  // resolveFileChipClickAction classifies plugin-associated files as `plugin_file`
  const action = resolveFileChipClickAction({
    path: "E:\\docs\\lesson.amf",
    label: "lesson.amf",
    isPluginAssociated: (p) => Boolean(matchPluginFileAssociation(p, [{ manifest: mathlabManifest, enabled: true }])),
  });
  expect(action).toEqual({ kind: "plugin_file", path: "E:\\docs\\lesson.amf" });

  let dispatchedPluginPath: string | null = null;
  let dispatchedTextViewerPath: string | null = null;
  dispatchMarkdownLinkAction(action, {
    openImage: () => {},
    openHtmlInBrowser: () => {},
    openPluginFile: (p) => {
      dispatchedPluginPath = p;
    },
    openRightPane: (p) => {
      dispatchedTextViewerPath = p;
    },
    openLocalFile: () => {},
    openExternalUrl: () => {},
  });
  expect(dispatchedPluginPath).toBe("E:\\docs\\lesson.amf");
  expect(dispatchedTextViewerPath).toBeNull();

  // End-to-end routeFileToAssociatedPlugin: opens plugin in sidebar & dispatches `openFile` command
  const receivedCommands: Array<{ name: string; args?: unknown }> = [];
  const mockMathlab: AnnaPlugin = {
    manifest: mathlabManifest,
    mount: () => ({
      Panel: () => null,
      onCommand: (cmd) => {
        receivedCommands.push({ name: cmd.name, args: cmd.args });
        return { ok: true };
      },
    }),
  };
  const host = createPluginHost({
    demoMode: true,
    palette: () => NORD_DARK,
    fontSizeDelta: () => 0,
    locale: () => "zh",
    builtins: [mockMathlab],
    windows: false,
  });

  const openedInSidebar: string[] = [];
  const outcome = await routeFileToAssociatedPlugin(
    {
      runtime: host.runtime,
      manager: host.manager,
      getWorkspaceId: () => "proj-1",
      openInSidebar: (pid) => openedInSidebar.push(pid),
    },
    "E:\\docs\\lesson.amf",
  );
  expect(outcome.handled).toBe(true);
  expect(outcome.match?.pluginId).toBe("anna.mathlab");
  expect(outcome.match?.openCommand).toBe("openFile");
  expect(openedInSidebar).toEqual(["anna.mathlab"]);
  expect(receivedCommands).toEqual([
    {
      name: "openFile",
      args: { path: "E:\\docs\\lesson.amf", filePath: "E:\\docs\\lesson.amf" },
    },
  ]);
  host.dispose();
});
