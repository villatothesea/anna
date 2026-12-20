import { mount, signal, View } from "nsh";
import "../client/registerDemoFixtures";
import { createAnnaStore } from "../client/annaClient";
import { preloadComposerDrafts } from "../client/composerBridge";
import { WorkbenchShell } from "../WorkbenchApp";

const store = createAnnaStore({ demoMode: true });
const ready = signal(false);

void preloadComposerDrafts().finally(() => {
  ready.set(true);
});

mount(() => (
  <View style={{ flex: 1 }}>
    <If when={ready()}>
      <WorkbenchShell demoMode store={store} skipAutoConnect />
    </If>
  </View>
));
