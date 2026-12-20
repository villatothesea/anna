import { expect, open, test } from "nsh/test";
import type { TextViewInline } from "nsh/base";
import { resolveThemePalette } from "../theme/nord";
import {
  buildEnrichedMarkdownDocument,
  isBareWebLinkLabel,
  isResolvablePublicWebUrl,
  truncateWebLinkTitle,
} from "./MarkdownMessage";

const BILI_URL =
  "https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333.1007.tianma.1-1-1&vd_source=abcdef";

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

test("isResolvablePublicWebUrl, isBareWebLinkLabel & buildEnrichedMarkdownDocument collapse only bare public URLs once titled", () => {
  expect(isResolvablePublicWebUrl(BILI_URL)).toBe(true);
  expect(isResolvablePublicWebUrl("https://github.com/org/repo")).toBe(true);
  expect(isResolvablePublicWebUrl("http://127.0.0.1:4173/preview")).toBe(false);
  expect(isResolvablePublicWebUrl("http://localhost:3000/")).toBe(false);
  expect(isResolvablePublicWebUrl("http://192.168.1.5/admin")).toBe(false);
  expect(isResolvablePublicWebUrl("http://10.0.0.2/")).toBe(false);
  expect(isResolvablePublicWebUrl("http://172.16.5.1/")).toBe(false);
  expect(isResolvablePublicWebUrl("http://[::1]:8080/")).toBe(false);

  expect(isBareWebLinkLabel(BILI_URL, BILI_URL)).toBe(true);
  expect(isBareWebLinkLabel("https://example.com/", "https://example.com")).toBe(true);
  expect(isBareWebLinkLabel("https://example.com/docs", "官方文档")).toBe(false);

  expect(truncateWebLinkTitle("  短标题  ", 48)).toBe("短标题");
  expect(truncateWebLinkTitle("A".repeat(60), 20)).toBe(`${"A".repeat(19)}…`);

  const md = `看 ${BILI_URL} 与 [官方文档](https://example.com/docs) 及 http://127.0.0.1:4173/app`;

  // 1. Before title resolves: bare public URL is extracted, link stays native clickable TextView link
  const before = buildEnrichedMarkdownDocument(md);
  expect(before.extractedBareWebUrls).toEqual([BILI_URL]);
  const beforeInlines = collectInlines(
    before.doc.blocks[0]?.type === "paragraph" ? before.doc.blocks[0].content : [],
  );
  expect(beforeInlines.some((n) => n.type === "custom" && n.name === "webLink")).toBe(false);

  // 2. Once title resolves: bare URL becomes `webLink` custom pill, while custom label & localhost stay native links
  const titles = new Map([[BILI_URL, "手把手打造纯原生零 WebView 渲染引擎"]]);
  const after = buildEnrichedMarkdownDocument(md, {
    resolvedWebTitles: titles,
    webTitlesKey: "1",
  });
  const afterInlines = collectInlines(
    after.doc.blocks[0]?.type === "paragraph" ? after.doc.blocks[0].content : [],
  );
  const webChips = afterInlines.filter(
    (n): n is Extract<TextViewInline, { type: "custom" }> => n.type === "custom" && n.name === "webLink",
  );
  const nativeLinks = afterInlines.filter(
    (n): n is Extract<TextViewInline, { type: "link" }> => n.type === "link",
  );
  expect(webChips.length).toBe(1);
  expect(webChips[0]!.attributes).toEqual({
    url: BILI_URL,
    title: "手把手打造纯原生零 WebView 渲染引擎",
  });
  expect(nativeLinks.map((l) => l.url)).toEqual([
    "https://example.com/docs",
    "http://127.0.0.1:4173/app",
  ]);
});

test("UI: local video cards render ONLY when file exists on disk, and bare long URLs collapse into theme-reactive browser-opening title pills", async () => {
  const lightPalette = resolveThemePalette("light", "ocean", "ocean", 8);
  const darkPalette = resolveThemePalette("dark", "ocean", "ocean", 8);
  const normHex = (raw?: string | null) =>
    raw ? raw.toLowerCase().replace(/^#([0-9a-f]{6})ff$/, "#$1") : undefined;

  const app = await open("./MarkdownMessage.webLinkAndVideo.fixture.tsx", {
    width: 960,
    height: 760,
    platform: "windows",
  });

  // 1. Mixed existing + missing local videos: only existing-demo.mp4 renders bottom playback card
  expect(app.layout("id:md-extracted-videos-row")).not.toBeNull();
  expect(app.layout("id:md-inline-video-existing-demo.mp4")).not.toBeNull();
  expect(app.layout("id:md-inline-video-pending-export.mp4")).toBeNull();
  // Text path in message body for pending-export.mp4 remains visible
  expect(app.texts().some((txt) => txt.includes("pending-export.mp4"))).toBe(true);

  // 2. Only missing video: bottom video row is completely hidden, text path remains
  await app.press("id:tab-video-missing");
  expect(app.layout("id:md-extracted-videos-row")).toBeNull();
  expect(app.layout("id:md-inline-video-future-clip.mp4")).toBeNull();
  expect(app.texts().some((txt) => txt.includes("future-clip.mp4"))).toBe(true);

  // 3. Assistant message bare Bilibili URL collapses into title pill; custom label & localhost stay intact
  await app.press("id:tab-web-assistant");
  const chipId = "id:md-web-link-www.bilibili.com_video_BV1xx411c7mD_spm_id_from_";
  expect(app.layout(chipId)).not.toBeNull();
  expect(app.texts()).toContain("手把手打造纯原生零 WebView 渲染引擎");
  expect(app.texts().some((txt) => txt.includes("spm_id_from="))).toBe(false);
  expect(app.texts().some((txt) => txt.includes("官方文档"))).toBe(true);
  expect(app.texts().some((txt) => txt.includes("http://127.0.0.1:4173/preview"))).toBe(true);

  // Click capsule -> opens full original URL in default browser
  await app.press(chipId);
  expect(app.openedUrls()).toContain(BILI_URL);

  // Live theme reactivity on capsule (Light -> Dark)
  expect(normHex(app.viewStyle(chipId)?.backgroundColor)).toBe(normHex(lightPalette.bgSurface));
  await app.press("id:toggle-theme");
  expect(normHex(app.viewStyle(chipId)?.backgroundColor)).toBe(normHex(darkPalette.bgSurface));

  // 4. Human user bubble (`surface="bubble"`) also collapses bare long URL into title pill
  await app.press("id:tab-web-bubble");
  expect(app.layout(chipId)).not.toBeNull();
  expect(app.texts()).toContain("手把手打造纯原生零 WebView 渲染引擎");
  expect(normHex(app.viewStyle(chipId)?.backgroundColor)).toBe(normHex(darkPalette.bgInput));
});
