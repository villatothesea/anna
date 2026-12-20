import "../client/registerDemoFixtures";
import { mount, signal, Text, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import { getThemePalette } from "../theme/nord";
import { DiffReviewPane } from "./DiffReviewPane";

const paneWidth = signal(560);
const store = createAnnaStore({ demoMode: true });
const palette = () => getThemePalette("light", "nord", "frost", 6);

// Match the exact bug-report scenario: active review sub-agent with 1 pending review comment
const proj = store.activeProject();
const agent = store.activeAgent();
if (proj && agent) {
  store.addDiffComment(proj.id, agent.id, agent.files[0]?.path ?? "src/app.ts", "new", 1, "Tighten header spacing");
}

function DiffHeaderLayoutFixture() {
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: palette().bgSurface }}>
      <View
        testID="diff-fixture-container"
        style={{
          width: paneWidth(),
          height: 600,
          backgroundColor: palette().bgElevated,
        }}
      >
        <DiffReviewPane
          store={store}
          palette={palette}
          themeMode={() => "light"}
          onRequestMerge={() => {}}
        />
      </View>

      {/* Width & locale controls for headless testing */}
      <View style={{ gap: 6, padding: 8 }}>
        <View role="button" testID="fixture-w-420" onPress={() => paneWidth.set(420)} style={{ padding: 6 }}>
          <Text style={{ fontSize: 11, color: palette().textPrimary }}>420</Text>
        </View>
        <View role="button" testID="fixture-w-560" onPress={() => paneWidth.set(560)} style={{ padding: 6 }}>
          <Text style={{ fontSize: 11, color: palette().textPrimary }}>560</Text>
        </View>
        <View role="button" testID="fixture-w-760" onPress={() => paneWidth.set(760)} style={{ padding: 6 }}>
          <Text style={{ fontSize: 11, color: palette().textPrimary }}>760</Text>
        </View>
        <View role="button" testID="fixture-lang-en" onPress={() => store.setLocale("en")} style={{ padding: 6 }}>
          <Text style={{ fontSize: 11, color: palette().textPrimary }}>EN</Text>
        </View>
        <View role="button" testID="fixture-lang-zh" onPress={() => store.setLocale("zh")} style={{ padding: 6 }}>
          <Text style={{ fontSize: 11, color: palette().textPrimary }}>ZH</Text>
        </View>
      </View>
    </View>
  );
}

mount(() => <DiffHeaderLayoutFixture />);
