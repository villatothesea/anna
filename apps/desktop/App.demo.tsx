import "./src/client/registerDemoFixtures";
import { mount } from "nsh";
import { WorkbenchApp } from "./src/WorkbenchApp";

export function DemoApp() {
  return <WorkbenchApp demoMode={true} />;
}

mount(DemoApp);
