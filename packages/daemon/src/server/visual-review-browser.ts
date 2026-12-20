import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Chrome / Edge `--app=<proxyUrl>` standalone frameless window launcher for Visual Review.
 *
 * Non-blocking, detached (`proc.unref?.()`), and strictly silent/degraded in headless or
 * automated test environments so unit tests never pop a foreground GUI window.
 */

export interface BrowserAppLaunchResult {
  launched: boolean;
  command: string | null;
  reason?: string;
}

export type VisualReviewBrowserLauncher = (proxyUrl: string) => BrowserAppLaunchResult;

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

export function launchVisualReviewBrowserApp(proxyUrl: string): BrowserAppLaunchResult {
  if (isHeadlessOrTestRuntime()) {
    return {
      launched: false,
      command: null,
      reason: "test_or_headless_runtime",
    };
  }

  const exe = detectAppBrowserExecutable();
  if (!exe) {
    return {
      launched: false,
      command: null,
      reason: "browser_not_found",
    };
  }

  const args = buildBrowserAppArgs(proxyUrl);
  const command = `${exe.includes(" ") ? `"${exe}"` : exe} ${args.join(" ")}`;

  try {
    const proc = Bun.spawn([exe, ...args], {
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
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
