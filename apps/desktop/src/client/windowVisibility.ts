import { signal } from "nsh";

/**
 * Process-wide reactive desktop window visibility signal (`true` when visible and not minimized).
 * Defaults to `true` so headless unit tests and foreground renders always keep animations active
 * unless explicitly hidden/minimized by `WorkbenchShell` (`windowState()`).
 */
const desktopWindowVisible = signal<boolean>(true);

/**
 * Process-wide reactive desktop window focus signal (`true` when the main window has OS focus).
 * Defaults to `true` so headless tests behave as foreground unless explicitly toggled.
 */
const desktopWindowFocused = signal<boolean>(true);

export function isDesktopWindowVisible(): boolean {
  return desktopWindowVisible();
}

export function setDesktopWindowVisible(visible: boolean): void {
  if (desktopWindowVisible() !== visible) {
    desktopWindowVisible.set(visible);
  }
}

export function isDesktopWindowFocused(): boolean {
  return desktopWindowFocused();
}

export function setDesktopWindowFocused(focused: boolean): void {
  if (desktopWindowFocused() !== focused) {
    desktopWindowFocused.set(focused);
  }
}
