import { effect, untracked } from "nsh";
import type { ImageAsset } from "nsh";
import { isAvailable as isDesktopAvailable, Tray } from "nsh/desktop";
import type { MenuItem, TrayModule } from "nsh/desktop";
import type { LocaleId } from "../../../../packages/shared/src/domain";
import { t } from "../i18n";

import trayIdlePng from "../assets/tray/tray-idle.png";
import trayRunningPng from "../assets/tray/tray-running.png";
import trayDevIdlePng from "../assets/tray/tray-dev-idle.png";
import trayDevRunningPng from "../assets/tray/tray-dev-running.png";

/**
 * Windows `NOTIFYICONDATAW.szTip` limit is 128 UTF-16 code units (including NUL).
 * Keeping dynamic tooltips strictly <= 110 UTF-16 code units prevents native truncation.
 */
export const TRAY_MAX_TOOLTIP_UTF16 = 110;

export interface TrayIconSet {
  readonly idle: ImageAsset | string;
  readonly running: ImageAsset | string;
}

export const PROD_TRAY_ICONS: TrayIconSet = {
  idle: trayIdlePng,
  running: trayRunningPng,
};

export const DEV_TRAY_ICONS: TrayIconSet = {
  idle: trayDevIdlePng,
  running: trayDevRunningPng,
};

/**
 * Truncates `text` so its UTF-16 code unit length never exceeds `maxUnits` (default 110),
 * avoiding broken surrogate pairs and appending `…` when truncated.
 */
export function truncateTrayTooltip(text: string, maxUnits = TRAY_MAX_TOOLTIP_UTF16): string {
  const cap = Math.max(4, Math.floor(maxUnits));
  if (text.length <= cap) return text;
  let end = cap - 1;
  // Avoid splitting a UTF-16 surrogate pair
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff && end > 1) {
    end -= 1;
  }
  return `${text.slice(0, end).trimEnd()}…`;
}

export function buildTrayTooltip(params: {
  locale: LocaleId;
  isDevMode: boolean;
  runningTaskLabels: readonly string[];
}): string {
  const prefix = params.isDevMode ? "[DEV] ANNA" : "ANNA";
  const count = params.runningTaskLabels.length;
  if (count <= 0) {
    return truncateTrayTooltip(`${prefix} · ${t(params.locale, "tray.statusIdle")}`);
  }
  const names = params.runningTaskLabels.slice(0, 4).join(", ");
  const extra = count > 4 ? ` +${count - 4}` : "";
  const runningText = t(params.locale, "tray.tooltipRunning", {
    count,
    names: `${names}${extra}`,
  });
  return truncateTrayTooltip(`${prefix} · ${runningText}`);
}

/**
 * Hard upper bound (UTF-16 code units) on every tray right-click menu item label.
 * Keeping native Win32 HMENU labels ultra-short avoids horizontal menu bloat and prevents
 * right-edge taskbar clamping from shifting the popup away from the clicked tray icon.
 */
export const TRAY_MENU_MAX_LABEL_LENGTH = 12;

export interface TrayMenuCallbacks {
  onShowMainWindow: () => void;
  onOpenSettings: () => void;
  onFullQuit: () => void;
}

/**
 * Builds the compact 3-action native system tray right-click menu:
 * 1) Open ANNA (`打开 ANNA` / `Open ANNA`)
 * 2) Settings (`设置` / `Settings`)
 * ---
 * 3) Quit (`退出` / `Quit`)
 *
 * Intentionally omits background status / daemon / worker rows (which live in the hover tooltip)
 * and shortcut columns so the native tray menu stays narrow and anchored tightly to the icon.
 * Note: right-click popup placement is handled natively by `nsh`'s `Tray.set({ menu })`.
 */
export function buildTrayMenu(locale: LocaleId, callbacks: TrayMenuCallbacks): MenuItem[] {
  return [
    {
      label: t(locale, "tray.menuOpen"),
      onSelect: () => callbacks.onShowMainWindow(),
    },
    {
      label: t(locale, "tray.menuSettings"),
      onSelect: () => callbacks.onOpenSettings(),
    },
    { type: "separator" },
    {
      label: t(locale, "tray.menuQuit"),
      onSelect: () => callbacks.onFullQuit(),
    },
  ];
}

export interface TrayControllerOptions {
  isRunning: () => boolean;
  runningTaskLabels: () => string[];
  locale: () => LocaleId;
  isDevMode: () => boolean;
  onShowMainWindow: () => void;
  onOpenSettings: () => void;
  onFullQuit: () => void;
  /** Override native Tray module (for deterministic unit tests). */
  tray?: TrayModule;
  /** Override desktop availability check (defaults to `isDesktopAvailable`). */
  enabled?: boolean;
  /** Override static icon sets (for deterministic unit tests). */
  icons?: { prod: TrayIconSet; dev: TrayIconSet };
}

export interface TrayController {
  /** Last icon asset pushed to `Tray.set`. */
  currentIcon: () => ImageAsset | string | null;
  /** Last tooltip pushed to `Tray.set`. */
  currentTooltip: () => string;
  /** Removes the tray icon via `Tray.set(null)` (immediate `NIM_DELETE`). */
  dispose: () => void;
}

export function createTrayController(options: TrayControllerOptions): TrayController {
  const enabled = options.enabled ?? isDesktopAvailable;
  const trayApi = options.tray ?? Tray;
  const iconSets = options.icons ?? { prod: PROD_TRAY_ICONS, dev: DEV_TRAY_ICONS };

  let disposed = false;
  let lastIcon: ImageAsset | string | null = null;
  let lastTooltip = "";
  let lastSignature: string | null = null;

  if (enabled) {
    effect(() => {
      const running = Boolean(options.isRunning());
      const labels = options.runningTaskLabels().slice();
      const locale = options.locale();
      const isDevMode = Boolean(options.isDevMode());

      untracked(() => {
        if (disposed) return;
        const set = isDevMode ? iconSets.dev : iconSets.prod;
        const icon = running ? set.running : set.idle;
        const tooltip = buildTrayTooltip({
          locale,
          isDevMode,
          runningTaskLabels: labels,
        });
        const signature = `${isDevMode ? 1 : 0}|${running ? 1 : 0}|${locale}|${tooltip}`;
        if (signature === lastSignature) return;

        const menu = buildTrayMenu(locale, {
          onShowMainWindow: options.onShowMainWindow,
          onOpenSettings: options.onOpenSettings,
          onFullQuit: options.onFullQuit,
        });

        lastSignature = signature;
        lastIcon = icon;
        lastTooltip = tooltip;
        try {
          trayApi.set({
            icon,
            tooltip,
            menu,
            onClick: () => options.onShowMainWindow(),
          });
        } catch {
          // Ignore tray API errors in headless environments
        }
      });
    });
  }

  return {
    currentIcon: () => lastIcon,
    currentTooltip: () => lastTooltip,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (enabled) {
        try {
          trayApi.set(null);
        } catch {
          // ignore
        }
      }
    },
  };
}
