import { mount } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import { WorkbenchShell } from "../WorkbenchApp";

export function FreshInstallDefaultsFixture() {
  const store = createAnnaStore({
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
  });
  store.dismissBootSplash();
  return <WorkbenchShell store={store} demoMode={false} skipAutoConnect={true} />;
}

mount(FreshInstallDefaultsFixture);
