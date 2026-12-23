import { existsSync } from "node:fs";
import { join } from "node:path";
import type { VisualReviewBrowserMode } from "@anna/shared";

/**
 * Local browser launcher for Visual Review V2.
 *
 * Defaults to opening `proxyUrl` directly in the user's local default browser (preserving
 * DevTools, tabs, extensions, and familiar navigation) while still supporting Chrome/Edge
 * `--app=<proxyUrl>` mode when explicitly requested.
 *
 * Non-blocking, detached (`proc.unref?.()`), and strictly silent/degraded in headless or
 * automated test environments so unit tests never pop a foreground GUI window.
 */

export interface BrowserAppLaunchResult {
  launched: boolean;
  command: string | null;
  reason?: string;
}

export interface BrowserLaunchOptions {
  mode?: VisualReviewBrowserMode;
}

export type VisualReviewBrowserLauncher = (
  proxyUrl: string,
  options?: BrowserLaunchOptions,
) => BrowserAppLaunchResult;

export function isHeadlessOrTestRuntime(): boolean {
  if (process.env.ANNA_VISUAL_REVIEW_NO_BROWSER === "1") return true;
  if (process.env.ANNA_DISABLE_GUI_LAUNCH === "1") return true;
  if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") return true;
  if (process.env.BUN_TEST || process.env.VITEST || process.env.JEST_WORKER_ID) return true;
  if (typeof Bun !== "undefined" && typeof Bun.main === "string" && /\.test\.[cm]?[jt]sx?$/i.test(Bun.main)) {
    return true;
  }
  if (process.argv.some((a) => a === "test" || /\.test\.[cm]?[jt]sx?$/i.test(a))) {
    return true;
  }
  return false;
}

export function detectAppBrowserExecutable(platform: NodeJS.Platform = process.platform): string | null {
  if (platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? "";
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const candidates = [
      join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
      join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe"),
    ];
    for (const exe of candidates) {
      if (exe && existsSync(exe)) return exe;
    }
    return Bun.which("chrome") ?? Bun.which("msedge") ?? null;
  }

  if (platform === "darwin") {
    const candidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ];
    for (const exe of candidates) {
      if (existsSync(exe)) return exe;
    }
    return Bun.which("google-chrome") ?? Bun.which("chromium") ?? null;
  }

  // Linux / others
  return (
    Bun.which("google-chrome") ??
    Bun.which("google-chrome-stable") ??
    Bun.which("microsoft-edge") ??
    Bun.which("chromium") ??
    Bun.which("chromium-browser") ??
    null
  );
}

export function buildBrowserAppArgs(proxyUrl: string): string[] {
  return [
    `--app=${proxyUrl}`,
    "--new-window",
    "--window-size=1280,860",
  ];
}

export function buildDefaultLocalBrowserSpec(
  proxyUrl: string,
  platform: NodeJS.Platform = process.platform,
): { argv: string[]; command: string } | null {
  if (platform === "win32") {
    // `cmd /c start "" <url>` launches the user's default local browser without stealing shell focus.
    return {
      argv: ["cmd.exe", "/c", "start", "", proxyUrl],
      command: `cmd.exe /c start "" ${proxyUrl}`,
    };
  }
  if (platform === "darwin") {
    return {
      argv: ["open", proxyUrl],
      command: `open ${proxyUrl}`,
    };
  }
  const opener = Bun.which("xdg-open");
  if (opener) {
    return {
      argv: [opener, proxyUrl],
      command: `${opener} ${proxyUrl}`,
    };
  }
  return null;
}

export function launchVisualReviewBrowserApp(
  proxyUrl: string,
  options?: BrowserLaunchOptions,
): BrowserAppLaunchResult {
  if (isHeadlessOrTestRuntime()) {
    return {
      launched: false,
      command: null,
      reason: "test_or_headless_runtime",
    };
  }

  const mode: VisualReviewBrowserMode = options?.mode ?? "default";

  // Default V2 behavior: open in the user's local default browser (with draggable edge-docked pill)
  if (mode === "default") {
    const defaultSpec = buildDefaultLocalBrowserSpec(proxyUrl);
    if (defaultSpec) {
      try {
        const proc = Bun.spawn(defaultSpec.argv, {
          stdout: "ignore",
          stderr: "ignore",
          stdin: "ignore",
          windowsHide: true,
        });
        proc.unref?.();
        return { launched: true, command: defaultSpec.command };
      } catch {
        // Fall through to explicit Chrome/Edge executable below
      }
    }
  }

  const exe = detectAppBrowserExecutable();
  if (!exe) {
    return {
      launched: false,
      command: null,
      reason: "browser_not_found",
    };
  }

  const args = mode === "app" ? buildBrowserAppArgs(proxyUrl) : [proxyUrl];
  const command = `${exe.includes(" ") ? `"${exe}"` : exe} ${args.join(" ")}`;

  try {
    const proc = Bun.spawn([exe, ...args], {
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
      windowsHide: true,
    });
    proc.unref?.();
    return { launched: true, command };
  } catch (err) {
    return {
      launched: false,
      command,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
