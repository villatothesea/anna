import { expect, open, test } from "nsh/test";
import { resolveFileTypeKind } from "./FileTypeIcon";
import {
  buildEnrichedMarkdownDocument,
  createStreamingBlockReuseCache,
  dispatchMarkdownLinkAction,
  isVideoPath,
  localPathToFileUri,
  resolveFileChipClickAction,
  resolveInlineVideoPlaybackSources,
  resolveMarkdownLinkAction,
} from "./MarkdownMessage";

test("isVideoPath & resolveFileTypeKind accurately classify .mp4/.webm/.mov/.m4v local video paths", () => {
  expect(isVideoPath("E:\\Captures\\demo.mp4")).toBe(true);
  expect(isVideoPath("file:///E:/Captures/preview.WEBM")).toBe(true);
  expect(isVideoPath("/Users/dev/recording.mov?v=2")).toBe(true);
  expect(isVideoPath("videos/clip.m4v")).toBe(true);
  expect(isVideoPath("E:\\Captures\\shot.png")).toBe(false);
  expect(isVideoPath("E:\\Captures\\README.md")).toBe(false);

  expect(resolveFileTypeKind("demo.mp4")).toBe("video");
  expect(resolveFileTypeKind("preview.webm")).toBe("video");
  expect(resolveFileTypeKind("capture.mov")).toBe("video");
  expect(resolveFileTypeKind("clip.m4v")).toBe("video");
});

test("buildEnrichedMarkdownDocument extracts deduplicated local videos and supports streaming block reuse", () => {
  const md = [
    "录制完成：[demo.mp4](file:///E:/Captures/demo.mp4) 与 E:\\Captures\\preview.webm。",
    "",
    "重复引用 `E:\\Captures\\demo.mp4`，以及相对路径 videos/tour.mov。",
  ].join("\n");

  const { extractedVideos } = buildEnrichedMarkdownDocument(md, {
    basePath: "E:\\Project",
  });

  expect(extractedVideos).toEqual([
    { path: "E:\\Captures\\demo.mp4", label: "demo.mp4", ext: "MP4" },
    { path: "E:\\Captures\\preview.webm", label: "E:\\Captures\\preview.webm", ext: "WEBM" },
    { path: "E:\\Project\\videos\\tour.mov", label: "videos/tour.mov", ext: "MOV" },
  ]);

  // Streaming reuse cache preserves extracted videos across settled leading blocks
  const cache = createStreamingBlockReuseCache();
  const frame1 = buildEnrichedMarkdownDocument("第一段：[clip.mp4](file:///E:/Captures/clip.mp4)\n\n第二段输", {
    streaming: true,
    streamingBlockCache: cache,
  });
  expect(frame1.extractedVideos.map((v) => v.path)).toEqual(["E:\\Captures\\clip.mp4"]);

  const frame2 = buildEnrichedMarkdownDocument(
    "第一段：[clip.mp4](file:///E:/Captures/clip.mp4)\n\n第二段输出完成。",
    {
      streaming: true,
      streamingBlockCache: cache,
    },
  );
  expect(frame2.extractedVideos.map((v) => v.path)).toEqual(["E:\\Captures\\clip.mp4"]);
});

test("resolveMarkdownLinkAction & dispatchMarkdownLinkAction route local videos to openVideo (system player)", () => {
  const calls: Array<{ kind: string; path: string }> = [];
  const handlers = {
    openImage: (path: string) => {
      calls.push({ kind: "image", path });
    },
    openVideo: (path: string) => {
      calls.push({ kind: "video", path });
    },
    openHtmlInBrowser: (path: string) => {
      calls.push({ kind: "browser", path });
    },
    openRightPane: (path: string) => {
      calls.push({ kind: "right_pane", path });
    },
    openLocalFile: (path: string) => {
      calls.push({ kind: "local_file", path });
    },
    openExternalUrl: (url: string) => {
      calls.push({ kind: "external_url", path: url });
    },
  };

  dispatchMarkdownLinkAction(
    resolveMarkdownLinkAction("file:///E:/Captures/demo.mp4"),
    handlers,
  );
  dispatchMarkdownLinkAction(
    resolveFileChipClickAction({ path: "E:\\Captures\\tour.mov", label: "tour.mov" }),
    handlers,
  );

  expect(calls).toEqual([
    { kind: "video", path: "E:\\Captures\\demo.mp4" },
    { kind: "video", path: "E:\\Captures\\tour.mov" },
  ]);
});

test("localPathToFileUri & resolveInlineVideoPlaybackSources prefer Daemon /api/media/stream with local file:/// fallback", () => {
  expect(localPathToFileUri("E:\\My Captures\\demo #1.mp4")).toBe(
    "file:///E:/My%20Captures/demo%20%231.mp4",
  );
  expect(localPathToFileUri("file:///E:/Captures/a.mp4")).toBe("file:///E:/Captures/a.mp4");

  const withStream = resolveInlineVideoPlaybackSources(
    "E:\\Captures\\demo.mp4",
    "http://127.0.0.1:48219/api/media/stream?path=E%3A%5CCaptures%5Cdemo.mp4&token=abc",
  );
  expect(withStream.primarySrc).toContain("http://127.0.0.1:48219/api/media/stream?");
  expect(withStream.fallbackSrc).toBe("file:///E:/Captures/demo.mp4");

  const offline = resolveInlineVideoPlaybackSources("E:\\Captures\\demo.mp4", null);
  expect(offline.primarySrc).toBe("file:///E:/Captures/demo.mp4");
  expect(offline.fallbackSrc).toBeNull();
});

test("UI: Desktop MarkdownMessage keeps video compact by default (0 <Video> mounted), expands native <Video> on Play, supports external player & unmounts on Collapse", async () => {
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
    seqId: 9950,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-video-card-ui-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd:
          "演示视频已导出：[launch-demo.mp4](file:///E:/Captures/launch-demo.mp4) 与 [preview.webm](file:///E:/Captures/preview.webm)",
        createdAt: Date.now(),
      },
    },
  });

  // 1. Default compact state: zero <Video> mounted (0 decoder overhead)
  expect(app.layout("id:md-extracted-videos-row")).not.toBeNull();
  expect(app.layout("id:md-inline-video-launch-demo.mp4")).not.toBeNull();
  expect(app.layout("id:md-inline-video-badge-launch-demo.mp4")).not.toBeNull();
  expect(app.layout("id:md-inline-video-play-launch-demo.mp4")).not.toBeNull();
  expect(app.layout("id:md-inline-video-player-launch-demo.mp4")).toBeNull();
  expect(app.layout("id:md-inline-video-native-launch-demo.mp4")).toBeNull();
  expect(app.layout("id:md-inline-video-preview.webm")).not.toBeNull();

  // 2. Clicking Play expands inline native <Video> player in 16:9 bounded stage
  await app.press("id:md-inline-video-play-launch-demo.mp4");
  expect(app.layout("id:md-inline-video-launch-demo.mp4")).toBeNull();
  expect(app.layout("id:md-inline-video-player-launch-demo.mp4")).not.toBeNull();
  const stage = app.layout("id:md-inline-video-stage-launch-demo.mp4");
  expect(stage).not.toBeNull();
  expect(stage!.height).toBeGreaterThanOrEqual(180);
  expect(stage!.height).toBeLessThanOrEqual(360);
  expect(app.layout("id:md-inline-video-native-launch-demo.mp4")).not.toBeNull();
  expect(app.layout("id:md-inline-video-collapse-launch-demo.mp4")).not.toBeNull();

  // 3. Clicking External Player button in expanded player toolbar dispatches fs.openPath(mode='open')
  await app.press("id:md-inline-video-external-launch-demo.mp4");
  expect(fsOpenCalls().at(-1)?.params).toEqual({
    path: "E:\\Captures\\launch-demo.mp4",
    mode: "open",
  });
  expect(app.layout("id:right-code-pane")).toBeNull();

  // 4. Clicking Collapse unmounts <Video> to release hardware decoder and returns to compact card
  await app.press("id:md-inline-video-collapse-launch-demo.mp4");
  expect(app.layout("id:md-inline-video-player-launch-demo.mp4")).toBeNull();
  expect(app.layout("id:md-inline-video-native-launch-demo.mp4")).toBeNull();
  expect(app.layout("id:md-inline-video-launch-demo.mp4")).not.toBeNull();

  // 5. Direct external-open shortcut on the second compact video card also dispatches mode='open'
  await app.press("id:md-inline-video-external-preview.webm");
  expect(fsOpenCalls().at(-1)?.params).toEqual({
    path: "E:\\Captures\\preview.webm",
    mode: "open",
  });
  expect(app.layout("id:md-inline-video-player-preview.webm")).toBeNull();
  expect(app.layout("id:right-code-pane")).toBeNull();
});
