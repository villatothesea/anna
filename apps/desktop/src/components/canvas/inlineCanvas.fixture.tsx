import "../../client/registerDemoFixtures";
import { mount, Scroll, signal, Text, View } from "nsh";
import { createAnnaStore } from "../../client/annaClient";
import { resolveThemePalette, type ThemeMode } from "../../theme/nord";
import { MarkdownMessage } from "../MarkdownMessage";

const SVG_MD = [
  "Here is a native GPU SVG figure:",
  "",
  "```svg",
  '<svg viewBox="0 0 360 160" xmlns="http://www.w3.org/2000/svg">',
  '  <defs><linearGradient id="g1" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="var(--accent)"/><stop offset="100%" stop-color="var(--ok)"/></linearGradient></defs>',
  '  <g transform="translate(20 20)">',
  '    <rect x="0" y="20" width="110" height="60" rx="8" fill="var(--card)" stroke="var(--accent)" stroke-width="1.5"/>',
  '    <text x="55" y="54" text-anchor="middle" font-size="13" fill="var(--text)">Gateway</text>',
  '    <path d="M110 50 H210" fill="none" stroke="url(#g1)" stroke-width="2" data-flow="req" data-every="600"/>',
  '    <circle cx="250" cy="50" r="28" fill="var(--accent-tint)" stroke="var(--accent)" stroke-width="1.5" data-anim="pulse"/>',
  '    <text x="250" y="54" text-anchor="middle" font-size="12" fill="var(--accent-text)">GPU</text>',
  "  </g>",
  "</svg>",
  "```",
  "",
  "```ts",
  "export const plainCode = 42;",
  "```",
].join("\n");

const MERMAID_MD = [
  "```mermaid",
  "flowchart LR",
  "  subgraph Core [ANNA Daemon]",
  "    A[Desktop UI] ==>|JSON-RPC| B{Router}",
  "    B -->|Sync| C[(SQLite WAL)]",
  "    B -.->|Async| D([Worker Pool])",
  "  end",
  "```",
].join("\n");

const FLOW_MD = [
  "```flow",
  'title: Request Pipeline',
  'node client @1,1 box "Client" | "Desktop"',
  'node api @2,1 box key "API" | "Router"',
  'node db @3,1 db "Postgres" | "Primary"',
  'edge client ==> api "GET /u" flow key',
  'edge api -.-> db "read" async',
  'edge db -> api "rows"',
  "```",
].join("\n");

const ANNA_UI_MD = [
  "```anna-ui",
  JSON.stringify(
    {
      title: "Tessel Rail Prototype",
      height: 220,
      state: { tab: "global", autoMerge: false },
      root: {
        type: "stack",
        flex: 1,
        children: [
          {
            type: "card",
            id: "stage-card",
            marginLeft: 20,
            paddingLeft: 32,
            bindState: "tab",
            transition: "vertical",
            pages: {
              global: {
                type: "col",
                gap: 8,
                children: [
                  { type: "text", id: "page-global-title", text: "全局编排预览", weight: "700" },
                  {
                    type: "button",
                    id: "toggle-automerge",
                    label: "自动合入开关",
                    activeWhen: { key: "autoMerge", equals: true },
                    action: { toggle: "autoMerge" },
                  },
                  {
                    type: "badge",
                    id: "automerge-on-badge",
                    label: "已开启自动合入",
                    tone: "green",
                    visibleWhen: { key: "autoMerge", equals: true },
                  },
                ],
              },
              roles: {
                type: "col",
                gap: 8,
                children: [
                  { type: "text", id: "page-roles-title", text: "角色模板预览", weight: "700" },
                  { type: "badge", label: "6 Built-in Roles", tone: "accent" },
                ],
              },
            },
          },
          {
            type: "rail",
            id: "proto-rail",
            position: "absolute",
            left: 0,
            top: 24,
            width: 40,
            zIndex: 10,
            bindState: "tab",
            items: [
              { id: "global", icon: "tuning" },
              { id: "roles", icon: "users-group" },
            ],
          },
        ],
      },
    },
    null,
    2,
  ),
  "```",
].join("\n");

const STREAMING_UI_MD = ['```anna-ui', '{"title": "Streaming Draft", "root": {"type": "col"'].join("\n");
const INVALID_MERMAID_MD = ["```mermaid", "not_a_valid_diagram ???", "```"].join("\n");
const NUMBERING_MD = [
  "1. **核心模块** `FE-WORKER`：这是第一条说明文字，用于验证首字精准对齐。",
  "   1.1 **子级要点** `C-139`：二级编号左边缘对齐一级正文首字。",
  "      1.1.1 三级细节文字，三级编号左边缘对齐二级正文首字。",
  "      1.1.2 深度链路父项，用于验证长前缀动态累进缩进。",
  "         1.1.2.1 四级长前缀条目，左边缘对齐 1.1.2 正文首字。",
  "            - 一级圆点条目，左边缘对齐 1.1.2.1 正文首字。",
  "              - 二级空心圆点条目，左边缘对齐一级圆点正文首字。",
  "2. 常规无加粗条目含 `steer` 芯片，验证清晰可读字重与深浅来回切换。",
  "   - 嵌套无序项含 `nestedCode` 芯片，验证同步刷新。",
  "",
  "- 无序列表条目含 `annad` 行内代码，用于验证深浅主题切换同步。",
].join("\n");

type Scenario =
  | "svg"
  | "mermaid"
  | "flow"
  | "anna-ui"
  | "streaming-ui"
  | "invalid-mermaid"
  | "numbering";

function InlineCanvasFixture() {
  const store = createAnnaStore({ demoMode: true });
  const scenario = signal<Scenario>("svg");
  const mode = signal<ThemeMode>("light");
  const palette = () => resolveThemePalette(mode(), "ocean", "ocean", 8);

  const mdText = () => {
    const s = scenario();
    if (s === "mermaid") return MERMAID_MD;
    if (s === "flow") return FLOW_MD;
    if (s === "anna-ui") return ANNA_UI_MD;
    if (s === "streaming-ui") return STREAMING_UI_MD;
    if (s === "invalid-mermaid") return INVALID_MERMAID_MD;
    if (s === "numbering") return NUMBERING_MD;
    return SVG_MD;
  };

  return (
    <View
      testID="canvas-fixture-root"
      style={{
        flex: 1,
        backgroundColor: palette().bgBase,
        padding: 16,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        {(
          ["svg", "mermaid", "flow", "anna-ui", "streaming-ui", "invalid-mermaid", "numbering"] as const
        ).map(
          (id) => (
            <View
              role="button"
              testID={`fixture-tab-${id}`}
              onPress={() => scenario.set(id)}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                backgroundColor: scenario() === id ? palette().accent : palette().bgSurface,
                cursor: "pointer",
              }}
            >
              <Text style={{ color: scenario() === id ? palette().accentFg : palette().textPrimary }}>
                {id}
              </Text>
            </View>
          ),
        )}
        <View
          role="button"
          testID="fixture-toggle-theme"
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
        <MarkdownMessage
          markdown={mdText}
          streaming={scenario() === "streaming-ui"}
          store={store}
          palette={palette}
          themeMode={mode}
          locale={() => "zh"}
        />
      </Scroll>
    </View>
  );
}

mount(InlineCanvasFixture);
