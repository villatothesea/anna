import { mount } from "nsh";
import { WorkbenchShell } from "../WorkbenchApp";

export function ShowcaseFixtureApp() {
  return <WorkbenchShell showcaseMode={true} bootFadeDurationMs={0} />;
}

mount(ShowcaseFixtureApp);
