import { mount, signal, View } from "nsh";
import { getThemePalette } from "../theme/nord";
import { SegmentedControl } from "./SlidingTabs";

const palette = () => getThemePalette("light", "forest");
const primaryValue = signal<"a" | "b" | "c">("a");
const secondaryValues = Array.from({ length: 7 }, () => signal<"off" | "on">("off"));

mount(() => (
  <View style={{ flex: 1, padding: 16, gap: 10, backgroundColor: palette().bgBase }}>
    <SegmentedControl<"a" | "b" | "c">
      testID="seg-primary"
      indicatorTestID="seg-primary-pill"
      value={primaryValue}
      onChange={(next) => primaryValue.set(next)}
      palette={palette}
      options={() => [
        { id: "a" as const, label: "深色结构", testID: "seg-opt-a" },
        { id: "b" as const, label: "浅色跟随", testID: "seg-opt-b" },
        { id: "c" as const, label: "自动跟随系统", testID: "seg-opt-c" },
      ]}
    />
    {secondaryValues.map((sig, idx) => (
      <SegmentedControl<"off" | "on">
        testID={`seg-extra-${idx}`}
        indicatorTestID={`seg-extra-${idx}-pill`}
        value={sig}
        onChange={(next) => sig.set(next)}
        palette={palette}
        options={() => [
          { id: "off" as const, label: "关闭", testID: `seg-extra-${idx}-off` },
          { id: "on" as const, label: "开启", testID: `seg-extra-${idx}-on` },
        ]}
      />
    ))}
  </View>
));
