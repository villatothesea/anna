import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import {
  collectConversationLightboxImages,
  findLightboxItemIndex,
  stepLightboxIndex,
} from "../client/lightboxGallery";
import type { ChatMessage } from "../client/types";
import { en, zh } from "../i18n";
import {
  isImageFilePath,
  kindOfFile,
  resolveLocalImageSrc,
  stripFileUriPath,
  toFileUri,
} from "../client/localFs";

const RPC_HOST = {
  host: {
    params: {},
    handlers: {
      "anna.rpc": null,
    },
  },
} as const;

let demoSeq = 9700;

async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: unknown,
  extra: Record<string, unknown> = {},
) {
  demoSeq += 1;
  await app.host.send("anna.event", {
    seqId: demoSeq,
    type,
    payload,
    ...extra,
  });
}

function demoRpcPosts(app: Awaited<ReturnType<typeof open>>, method: string) {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
    .filter((d) => d.method === method);
}

test("Image path & URI helpers: all 8 image extensions + Windows absolute path / file:/// normalization", () => {
  // All 8 supported image extensions (case-insensitive)
  for (const ext of ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "ico", "PNG", "JPEG", "WEBP"]) {
    expect(isImageFilePath(`E:\\Shots\\sample.${ext}`)).toBe(true);
    expect(isImageFilePath(`file:///E:/Shots/sample.${ext}`)).toBe(true);
    expect(kindOfFile(`sample.${ext}`, false)).toBe("img");
  }

  // Handles `#` in Windows local folder/file names as well as `?query` on URLs
  expect(isImageFilePath("C:\\Workspace\\font #1\\01_A_baseline_dark.png")).toBe(true);
  expect(isImageFilePath("http://127.0.0.1:48219/assets/uploads/clip.png?token=xyz")).toBe(true);

  // Non-image files must remain false
  for (const nonImg of ["annaClient.ts", "preview.html", "README.md", "schema.sql", "noext"]) {
    expect(isImageFilePath(nonImg)).toBe(false);
  }

  // Windows path -> canonical file:/// URI
  expect(toFileUri("C:\\workspace\\project\\docs\\01_A_baseline_dark.png")).toBe(
    "file:///C:/workspace/project/docs/01_A_baseline_dark.png",
  );
  expect(resolveLocalImageSrc("C:/workspace/project/docs/01_A_baseline_dark.png")).toBe(
    "file:///C:/workspace/project/docs/01_A_baseline_dark.png",
  );

  // Already file:/// URI does NOT double-prefix or double-encode
  expect(resolveLocalImageSrc("file:///C:/workspace/font-lab/01_A_baseline_dark.png")).toBe(
    "file:///C:/workspace/font-lab/01_A_baseline_dark.png",
  );
  expect(resolveLocalImageSrc("file:///E:/my%20shots/01%20%23dark.png")).toBe(
    "file:///E:/my%20shots/01%20%23dark.png",
  );

  // Raw Windows path with spaces, `#`, and CJK gets segment-encoded while keeping drive colon `C:`
  expect(resolveLocalImageSrc("C:\\Users\\demo\\anna img #测试\\01 A 测试 #1.png")).toBe(
    "file:///C:/Users/demo/anna%20img%20%23%E6%B5%8B%E8%AF%95/01%20A%20%E6%B5%8B%E8%AF%95%20%231.png",
  );

  // POSIX path
  expect(resolveLocalImageSrc("/Users/demo/my shot.webp")).toBe(
    "file:///Users/demo/my%20shot.webp",
  );

  // data:, http://, https://, asset: pass through unchanged
  const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
  const localHttp = "http://127.0.0.1:48219/assets/uploads/clip.png?token=abc";
  expect(resolveLocalImageSrc(dataUrl)).toBe(dataUrl);
  expect(resolveLocalImageSrc(localHttp)).toBe(localHttp);
  expect(resolveLocalImageSrc("asset:/icon.png")).toBe("asset:/icon.png");

  // stripFileUriPath reverses file:/// back to native Windows path
  expect(stripFileUriPath("file:///C:/workspace/font%20lab/01_A_baseline_dark.png")).toBe(
    "C:\\workspace\\font lab\\01_A_baseline_dark.png",
  );
});

test("Store unified lightbox routing: openLocalImageLightbox, openLocalFileEntry, previewAttachment & openImagePreview never open RightPane IMG view", async () => {
  const store = createAnnaStore({ demoMode: false });
  store.collapseRightPane();
  expect(store.rightPaneOpen()).toBe(false);

  // 1. Direct Windows absolute path
  await store.openLocalImageLightbox(
    "C:\\workspace\\project\\docs\\font-lab\\01_A_baseline_dark.png",
    "01_A_baseline_dark.png",
  );
  expect(store.lightboxImage()).toEqual({
    src: "file:///C:/workspace/project/docs/font-lab/01_A_baseline_dark.png",
    name: "01_A_baseline_dark.png",
    path: "C:\\workspace\\project\\docs\\font-lab\\01_A_baseline_dark.png",
  });
  expect(store.rightPaneOpen()).toBe(false);
  expect(store.rightView().kind).toBe("overview");

  // 2. file:/// URI input
  store.closeImageLightbox();
  await store.openLocalImageLightbox("file:///E:/Shots/my%20shot%20%232.bmp");
  expect(store.lightboxImage()).toEqual({
    src: "file:///E:/Shots/my%20shot%20%232.bmp",
    name: "my shot #2.bmp",
    path: "E:\\Shots\\my shot #2.bmp",
  });

  // 3. FileTree entry with image extension (.bmp) -> opens ImageLightbox, not RightPane
  store.closeImageLightbox();
  await store.openLocalFileEntry({
    name: "capture.bmp",
    fullPath: "E:\\Shots\\capture.bmp",
    kind: "img",
    ext: "bmp",
  });
  expect(store.lightboxImage()?.src).toBe("file:///E:/Shots/capture.bmp");
  expect(store.lightboxImage()?.name).toBe("capture.bmp");
  expect(store.rightPaneOpen()).toBe(false);
  expect(store.rightView().kind).toBe("overview");

  // 4. Attachment with only local path (no previewUrl/dataUrl) -> opens ImageLightbox, not RightPane
  store.closeImageLightbox();
  await store.previewAttachment({
    id: "att-local-1",
    name: "diagram.webp",
    kind: "file",
    mimeType: "application/octet-stream",
    path: "E:\\Shots\\diagram.webp",
  });
  expect(store.lightboxImage()?.src).toBe("file:///E:/Shots/diagram.webp");
  expect(store.rightPaneOpen()).toBe(false);

  // 5. Legacy openImagePreview redirects to ImageLightbox
  store.closeImageLightbox();
  store.openImagePreview("E:\\Shots\\legacy.jpeg", "legacy.jpeg");
  expect(store.lightboxImage()?.src).toBe("file:///E:/Shots/legacy.jpeg");
  expect(store.rightPaneOpen()).toBe(false);
  expect(store.rightView().kind).toBe("overview");
});

test("UI: Clicking image FileLinkChip in chat opens borderless ImageLightbox instead of fs.openPath / RightPane", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await emitDemoEvent(
    app,
    "chat.message",
    {
      message: {
        id: "srv-img-chip-1",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA",
        contentMd:
          "对比截图已生成：[01_A_baseline_dark.png](file:///C:/workspace/project/docs/font-lab/01_A_baseline_dark.png)\n\n相关源码：[annaClient.ts](file:///E:/Repo/src/annaClient.ts)。",
        createdAt: Date.now(),
      },
    },
  );

  const imgChipId = "id:md-file-link-01_A_baseline_dark.png";
  const tsChipId = "id:md-file-link-annaClient.ts";
  expect(app.layout(imgChipId)).not.toBeNull();
  expect(app.layout(tsChipId)).not.toBeNull();

  const beforeOpenCount = demoRpcPosts(app, "fs.openPath").length;

  // Clicking the image FileLinkChip opens ImageLightbox directly (NOT RightPane, NOT fs.openPath)
  await app.press(imgChipId);
  expect(app.layout("id:image-lightbox-img")).not.toBeNull();
  expect(app.layout("id:right-img-pane")).toBeNull();
  expect(app.texts()).toContain("100%");
  expect(app.texts()).toContain("01_A_baseline_dark.png");
  expect(demoRpcPosts(app, "fs.openPath").length).toBe(beforeOpenCount);

  // Clicking outside backdrop dismisses cleanly
  await app.press("id:image-lightbox-backdrop");
  expect(app.layout("id:image-lightbox-img")).toBeNull();

  // Re-open via right-click context menu "预览图片" and dismiss via Esc; verify "发送到会话" is also offered
  await app.rightClick(imgChipId);
  expect(app.layout("id:ctx-img-preview")).not.toBeNull();
  expect(app.layout("id:ctx-img-send-to-chat")).not.toBeNull();
  await app.press("id:ctx-img-preview");
  expect(app.layout("id:image-lightbox-img")).not.toBeNull();
  expect(app.layout("id:right-img-pane")).toBeNull();
  await app.keyboard.press("escape");
  expect(app.layout("id:image-lightbox-img")).toBeNull();

  // Non-image code FileLinkChip opens in RightPane code reader and does NOT open ImageLightbox
  const beforeReadCount = demoRpcPosts(app, "fs.readFile").length;
  await app.press(tsChipId);
  expect(app.layout("id:image-lightbox-img")).toBeNull();
  expect(app.layout("id:right-code-pane")).not.toBeNull();
  const readPosts = demoRpcPosts(app, "fs.readFile");
  expect(readPosts.length).toBe(beforeReadCount + 1);
  expect(readPosts[readPosts.length - 1]?.params?.path).toBe("E:\\Repo\\src\\annaClient.ts");
});

test("UI: Clicking image files in FileTreePane opens ImageLightbox while keeping FileTree undisturbed", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Open FileTree in RightPane
  await app.press("id:topbar-filetree-btn");
  await app.wait(60);
  expect(app.layout("id:local-file-tree")).not.toBeNull();

  // Expand assets folder and click anna-icon.png
  await app.press("id:ft-entry-assets");
  await app.wait(60);
  expect(app.layout("id:ft-entry-anna-icon.png")).not.toBeNull();

  await app.press("id:ft-entry-anna-icon.png");
  await app.wait(40);

  // Borderless ImageLightbox opens; RightPane NEVER switches to right-img-pane
  expect(app.layout("id:image-lightbox-img")).not.toBeNull();
  expect(app.layout("id:right-img-pane")).toBeNull();
  expect(app.layout("id:local-file-tree")).not.toBeNull();

  await app.keyboard.press("escape");
  expect(app.layout("id:image-lightbox-img")).toBeNull();
});

test("C-244 UI: Right-click image (chip & ImageLightbox) shows Send to Chat, attaches to composer without duplicates & closes lightbox", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. Right-click image link chip in chat -> "发送到会话" attaches image to composer
  await app.press("id:topbar-filetree-btn");
  await app.wait(60);
  await app.press("id:ft-entry-assets");
  await app.wait(60);
  await app.press("id:ft-entry-anna-icon.png");
  await app.wait(40);
  expect(app.layout("id:image-lightbox-stage")).not.toBeNull();

  // Right-click inside ImageLightbox -> shows in-dialog menu with "发送到会话"
  await app.rightClick("id:image-lightbox-stage");
  expect(app.layout("id:image-lightbox-context-menu")).not.toBeNull();
  expect(app.layout("id:ctx-img-send-to-chat")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("发送到会话");

  // Click "发送到会话" -> closes lightbox and attaches anna-icon.png chip in composer
  await app.press("id:ctx-img-send-to-chat");
  await app.wait(40);
  expect(app.layout("id:image-lightbox-img")).toBeNull();
  expect(app.texts().join("\n")).toContain("anna-icon.png");
  const firstChipCount = app.texts().filter((s) => s === "anna-icon.png").length;

  // Re-open same image and send again -> deduplicated, count stays identical
  await app.press("id:ft-entry-anna-icon.png");
  await app.wait(40);
  await app.rightClick("id:image-lightbox-stage");
  await app.press("id:ctx-img-send-to-chat");
  await app.wait(40);
  const secondChipCount = app.texts().filter((s) => s === "anna-icon.png").length;
  expect(secondChipCount).toBe(firstChipCount);
});

test("C-252: collectConversationLightboxImages scopes strictly to one conversation, deduplicates in order, and navigates cleanly", async () => {
  const mkMsg = (id: string, text: string, attachments?: ChatMessage["attachments"]): ChatMessage => ({
    id,
    kind: "human",
    sender: "VILLA",
    subtag: "",
    time: "12:00",
    text,
    attachments,
  });

  const convA: ChatMessage[] = [
    mkMsg("m1", "See ![first](C:\\shots\\a.png) and duplicate ![dup](C:\\shots\\a.png)", [
      { id: "att1", name: "att.png", kind: "image", mimeType: "image/png", path: "C:\\shots\\att.png" },
    ]),
    mkMsg("m2", "Inline <img src=\"C:\\shots\\html.webp\" /> and [link](docs/rel.jpg)"),
  ];
  const itemsA = collectConversationLightboxImages(convA, "E:\\Proj");
  expect(itemsA.map((i) => i.name)).toEqual(["att.png", "first", "html.webp", "link"]);
  expect(itemsA[3]?.path).toBe("E:\\Proj\\docs\\rel.jpg");

  // Unrelated conversation images never leak into convA
  const convB: ChatMessage[] = [mkMsg("m3", "![other](C:\\other\\secret.png)")];
  const itemsB = collectConversationLightboxImages(convB, "E:\\Proj");
  expect(itemsB.map((i) => i.name)).toEqual(["other"]);
  expect(itemsA.some((i) => i.path?.includes("secret.png"))).toBe(false);

  expect(findLightboxItemIndex(itemsA, itemsA[2]!)).toBe(2);
  expect(stepLightboxIndex(0, 3, -1)).toBe(0);
  expect(stepLightboxIndex(2, 3, 1)).toBe(2);
  expect(stepLightboxIndex(1, 3, 1)).toBe(2);

  // Store-level gallery open / navigate / single-image reset / close
  const store = createAnnaStore({ demoMode: true });
  await store.openLocalImageLightbox(itemsA[1]!.path!, itemsA[1]!.name, itemsA[1]!.src, {
    gallery: itemsA,
  });
  expect(store.lightboxGallery().length).toBe(4);
  expect(store.lightboxIndex()).toBe(1);
  store.navigateImageLightbox(1);
  expect(store.lightboxIndex()).toBe(2);
  expect(store.lightboxImage()?.name).toBe("html.webp");
  store.navigateImageLightbox(-1);
  store.navigateImageLightbox(-1);
  expect(store.lightboxIndex()).toBe(0);
  // Clamped at boundary 0
  store.navigateImageLightbox(-1);
  expect(store.lightboxIndex()).toBe(0);

  // Opening a single image without gallery clears arrows/counter
  await store.openLocalImageLightbox("C:\\solo\\one.png", "one.png");
  expect(store.lightboxGallery().length).toBe(0);
  expect(store.lightboxIndex()).toBe(-1);

  store.closeImageLightbox();
  expect(store.lightboxGallery().length).toBe(0);
  expect(store.lightboxIndex()).toBe(-1);

  // zh/en i18n parity for new lightbox keys
  for (const k of ["lightbox.prevA11y", "lightbox.nextA11y", "lightbox.hintGallery"] as const) {
    expect(zh[k].length).toBeGreaterThan(0);
    expect(en[k].length).toBeGreaterThan(0);
  }
});

test("C-252 UI: ImageLightbox hides arrows/counter for single image and supports click + ArrowLeft/ArrowRight switching", async () => {
  const app = await open("./imageLightboxGallery.fixture.tsx", {
    width: 960,
    height: 640,
    platform: "windows",
  });

  // 1. Single image: no prev/next arrows, no counter
  await app.press("id:open-single");
  await app.waitUntil(() => app.layout("id:image-lightbox-stage") !== null);
  expect(app.layout("id:image-lightbox-prev-btn")).toBeNull();
  expect(app.layout("id:image-lightbox-next-btn")).toBeNull();
  expect(app.layout("id:image-lightbox-counter-label")).toBeNull();
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.layout("id:image-lightbox-stage") === null);

  // 2. Multi-image gallery (starts at index 1 -> 2 / 3)
  await app.press("id:open-gallery");
  await app.waitUntil(() => app.layout("id:image-lightbox-counter-label") !== null);
  expect(app.layout("id:image-lightbox-prev-btn")).not.toBeNull();
  expect(app.layout("id:image-lightbox-next-btn")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("2 / 3");
  expect(app.texts().join("\n")).toContain("shot-2.svg");

  // Wheel zoom in, then switch with ArrowRight -> goes to 3 / 3 (next disabled) and resets zoom to 100%
  await app.wheel("id:image-lightbox-backdrop", { y: -3 });
  await app.waitUntil(() => !app.texts().includes("100%"));
  await app.keyboard.press("right");
  await app.waitUntil(() => app.texts().includes("3 / 3"));
  expect(app.texts().join("\n")).toContain("shot-3.svg");
  expect(app.texts().join("\n")).toContain("100%");
  expect(app.accessibility("id:image-lightbox-next-btn")?.disabled).toBe(true);

  // ArrowLeft -> back to 2 / 3
  await app.keyboard.press("left");
  await app.waitUntil(() => app.texts().includes("2 / 3"));
  expect(app.texts().join("\n")).toContain("shot-2.svg");

  // Click prev button -> 1 / 3 (prev disabled)
  await app.press("id:image-lightbox-prev-btn");
  await app.waitUntil(() => app.texts().includes("1 / 3"));
  expect(app.texts().join("\n")).toContain("shot-1.svg");
  expect(app.accessibility("id:image-lightbox-prev-btn")?.disabled).toBe(true);
});
