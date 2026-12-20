import "../client/registerDemoFixtures";
import { mount, Scroll, signal, Text, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import { resolveThemePalette, type ThemeMode } from "../theme/nord";
import { MarkdownMessage } from "./MarkdownMessage";

const BILI_URL =
  "https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333.1007.tianma.1-1-1&vd_source=abcdef";

const VIDEO_MIXED_MD = [
  "已导出视频：[existing-demo.mp4](file:///E:/Captures/existing-demo.mp4)",
  "",
  "计划稍后生成：[pending-export.mp4](file:///E:/Captures/pending-export.mp4)",
].join("\n");

const VIDEO_ONLY_MISSING_MD = "尚未开始录制：[future-clip.mp4](file:///E:/Captures/future-clip.mp4)";

const WEB_LINKS_MD = [
  `看看这个视频：${BILI_URL}`,
  "",
  "自定义标题保持原样：[官方文档](https://example.com/docs)",
  "",
  "本机预览地址不解析：http://127.0.0.1:4173/preview",
].join("\n");

type TabId = "video-mixed" | "video-missing" | "web-assistant" | "web-bubble";

function WebLinkAndVideoFixture() {
  const store = createAnnaStore({ demoMode: true });
  const tab = signal<TabId>("video-mixed");
  const mode = signal<ThemeMode>("light");
  const palette = () => resolveThemePalette(mode(), "ocean", "ocean", 8);

  const checkVideoExists = async (path: string): Promise<boolean> => {
    return path.toLowerCase().includes("existing-demo.mp4");
  };

  const resolveWebTitle = async (url: string): Promise<string | null> => {
    if (url === BILI_URL) {
      return "手把手打造纯原生零 WebView 渲染引擎";
    }
    return null;
  };

  const activeMd = () => {
    const t = tab();
    if (t === "video-missing") return VIDEO_ONLY_MISSING_MD;
    if (t === "web-assistant" || t === "web-bubble") return WEB_LINKS_MD;
    return VIDEO_MIXED_MD;
  };

  return (
    <View
      testID="web-video-fixture-root"
      style={{
        flex: 1,
        backgroundColor: palette().bgBase,
        padding: 16,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", gap: 6 }}>
        {(["video-mixed", "video-missing", "web-assistant", "web-bubble"] as const).map((id) => (
          <View
            role="button"
            testID={`tab-${id}`}
            onPress={() => tab.set(id)}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 6,
              backgroundColor: tab() === id ? palette().accent : palette().bgSurface,
              cursor: "pointer",
            }}
          >
            <Text style={{ color: tab() === id ? palette().accentFg : palette().textPrimary }}>
              {id}
            </Text>
          </View>
        ))}
        <View
          role="button"
          testID="toggle-theme"
          onPress={() => mode.set(mode() === "light" ? "dark" : "light")}
          style={{
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: 6,
            backgroundColor: palette().bgElevated,
            cursor: "pointer",
          }}
        >
          <Text style={{ color: palette().textPrimary }}>{mode()}</Text>
        </View>
      </View>

      <Scroll style={{ flex: 1 }}>
        <If
          when={tab() === "web-bubble"}
          else={
            <MarkdownMessage
              markdown={activeMd}
              surface="default"
              store={store}
              palette={palette}
              themeMode={mode}
              locale={() => "zh"}
              checkVideoFileExists={checkVideoExists}
              resolveWebLinkTitle={resolveWebTitle}
            />
          }
        >
          <MarkdownMessage
            markdown={() => WEB_LINKS_MD}
            surface="bubble"
            store={store}
            palette={palette}
            themeMode={mode}
            locale={() => "zh"}
            checkVideoFileExists={checkVideoExists}
            resolveWebLinkTitle={resolveWebTitle}
          />
        </If>
      </Scroll>
    </View>
  );
}

mount(WebLinkAndVideoFixture);
