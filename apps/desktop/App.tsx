import "./src/publicReleaseFlag";
import { mount } from "nsh";
import { WorkbenchApp } from "./src/WorkbenchApp";
import { preloadBootThemePrefs } from "./src/theme/bootThemePrefs";

// Pre-hydrate persisted theme preferences from native Storage before mount so the very first
// painted BootSplash frame hits the user's selected theme with zero default-theme flash.
void preloadBootThemePrefs();

export function App() {
  return <WorkbenchApp demoMode={false} />;
}

mount(App);
