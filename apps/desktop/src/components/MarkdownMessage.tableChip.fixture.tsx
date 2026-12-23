import "../client/registerDemoFixtures";
import { mount, signal, Text, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import { getThemePalette } from "../theme/nord";
import { MarkdownMessage } from "./MarkdownMessage";

const TABLE_MD = [
  "| 文件路径 | 变更说明 | 验证状态 |",
  "| --- | --- | --- |",
  "| [.github/workflows/ci.yml](file:///E:/Repo/.github/workflows/ci.yml) | 补齐 Windows / macOS 构建流水线与缓存策略 | 已通过全量检查并合并 |",
  "| [apps/desktop/src/components/MarkdownMessage.tsx](file:///E:/Repo/apps/desktop/src/components/MarkdownMessage.tsx) | 修复表格单元格内路径芯片溢出穿列 | 待复核验收完成 |",
  "| `packages/shared/src/domain.ts` | 纯类型契约对齐 | 正常 |",
].join("\n");

function TableChipFixture() {
  const store = createAnnaStore({ demoMode: true });
  const width = signal(520);
  const palette = () => getThemePalette("dark", "stone", "cobalt-blue", 6);

  return (
    <View style={{ flex: 1, backgroundColor: palette().bgBase, padding: 16, gap: 12 }}>
      <View
        testID="table-fixture-box"
        style={{
          width: width(),
          backgroundColor: palette().bgSurface,
          padding: 12,
        }}
      >
        <MarkdownMessage
          testID="table-fixture-md"
          markdown={() => TABLE_MD}
          store={store}
          palette={palette}
          themeMode={() => "dark"}
          locale={() => "zh"}
          surface="default"
          basePath={() => "E:\\Repo"}
        />
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View role="button" testID="tbl-w-360" onPress={() => width.set(360)} style={{ padding: 6 }}>
          <Text style={{ color: palette().textPrimary }}>360</Text>
        </View>
        <View role="button" testID="tbl-w-520" onPress={() => width.set(520)} style={{ padding: 6 }}>
          <Text style={{ color: palette().textPrimary }}>520</Text>
        </View>
      </View>
    </View>
  );
}

mount(() => <TableChipFixture />);
