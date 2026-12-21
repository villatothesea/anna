import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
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

  // Re-open via right-click context menu "预览图片" and dismiss via Esc
  await app.rightClick(imgChipId);
  expect(app.layout("id:ctx-img-preview")).not.toBeNull();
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
