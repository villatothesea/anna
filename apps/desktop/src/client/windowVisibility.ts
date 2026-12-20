import { signal } from "nsh";

/**
 * Process-wide reactive desktop window visibility signal (`true` when visible and not minimized).
 * Defaults to `true` so headless unit tests and foreground renders always keep animations active
 * unless explicitly hidden/minimized by `WorkbenchShell` (`windowState()`).
 */
const desktopWindowVisible = signal<boolean>(true);

export function isDesktopWindowVisible(): boolean {
  return desktopWindowVisible();
}

export function setDesktopWindowVisible(visible: boolean): void {
  if (desktopWindowVisible() !== visible) {
    desktopWindowVisible.set(visible);
  }
}
