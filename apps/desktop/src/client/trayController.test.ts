import { batch, signal } from "nsh";
import { expect, test } from "nsh/test";
import type { MenuItem, TrayModule, TrayOptions } from "nsh/desktop";
import type { LocaleId } from "../../../../packages/shared/src/domain";
import {
  buildTrayMenu,
  buildTrayTooltip,
  createTrayController,
  DEV_TRAY_ICONS,
  PROD_TRAY_ICONS,
  TRAY_MAX_TOOLTIP_UTF16,
  TRAY_MENU_MAX_LABEL_LENGTH,
  truncateTrayTooltip,
  type TrayIconSet,
} from "./trayController";
import { setDesktopWindowVisible } from "./windowVisibility";

function makeFakeIcons(prefix: string): TrayIconSet {
  return {
    idle: `${prefix}-idle`,
    running: `${prefix}-running`,
  };
}

type ActionMenuItem = Exclude<MenuItem, { type: "separator" }>;

function extractActionItems(menu: TrayOptions["menu"]): ActionMenuItem[] {
  return (menu ?? []).filter(
    (m): m is ActionMenuItem => Boolean(m) && !("type" in (m as object)),
  );
}

test("trayController: zero-timer static icon switching between idle and running (Prod & DEV) with deduplicated Tray.set pushes", () => {
  const isRunning = signal(false);
  const runningLabels = signal<string[]>([]);
  const locale = signal<LocaleId>("zh");
  const isDevMode = signal(false);

  const snapshots: Array<TrayOptions | null> = [];
  const tray: TrayModule = {
    set(opts) {
      snapshots.push(opts);
    },
  };

  let showCalls = 0;
  let settingsCalls = 0;
  let fullQuitCalls = 0;

  const ctrl = createTrayController({
    isRunning,
    runningTaskLabels: runningLabels,
    locale,
    isDevMode,
    onShowMainWindow: () => {
      showCalls += 1;
    },
    onOpenSettings: () => {
      settingsCalls += 1;
    },
    onFullQuit: () => {
      fullQuitCalls += 1;
    },
    tray,
    enabled: true,
    icons: { prod: makeFakeIcons("prod"), dev: makeFakeIcons("dev") },
  });

  // 1) Initial idle state: exactly 1 push using static prod-idle
  expect(snapshots.length).toBe(1);
  expect(ctrl.currentIcon()).toBe("prod-idle");
  expect(ctrl.currentTooltip()).toContain("ANNA");

  // 2) Hide main window + transition to running -> single static switch to prod-running
  setDesktopWindowVisible(false);
  batch(() => {
    runningLabels.set(["ANNA", "BE-WORKER"]);
    isRunning.set(true);
  });
  expect(snapshots.length).toBe(2);
  expect(ctrl.currentIcon()).toBe("prod-running");
  expect(ctrl.currentTooltip()).toContain("BE-WORKER");
  // Running task names stay in tooltip only, never polluting the compact 3-item menu
  expect(extractActionItems(snapshots[1]?.menu).map((i) => i.label)).toEqual([
    "打开 ANNA",
    "设置",
    "退出",
  ]);

  // 3) Re-emitting identical running labels triggers 0 extra Tray.set syscalls
  runningLabels.set(["ANNA", "BE-WORKER"]);
  expect(snapshots.length).toBe(2);

  // 4) Switching to DEV mode while running switches directly to dev-running
  isDevMode.set(true);
  expect(snapshots.length).toBe(3);
  expect(ctrl.currentIcon()).toBe("dev-running");
  expect(ctrl.currentTooltip()).toContain("[DEV] ANNA");

  // 5) Returning to idle switches once back to dev-idle
  batch(() => {
    isRunning.set(false);
    runningLabels.set([]);
  });
  expect(snapshots.length).toBe(4);
  expect(ctrl.currentIcon()).toBe("dev-idle");

  // 6) Click & compact 3-item context menu callbacks wire cleanly
  const latest = snapshots[snapshots.length - 1]!;
  latest.onClick?.({ bounds: null });
  expect(showCalls).toBe(1);
  const items = extractActionItems(latest.menu);
  expect(items.length).toBe(3);
  items[0]?.onSelect?.(); // Open ANNA
  expect(showCalls).toBe(2);
  items[1]?.onSelect?.(); // Settings
  expect(settingsCalls).toBe(1);
  items[2]?.onSelect?.(); // Quit
  expect(fullQuitCalls).toBe(1);

  // 7) Locale switch updates menu labels cleanly in English
  locale.set("en");
  expect(snapshots.length).toBe(5);
  expect(extractActionItems(snapshots[4]?.menu).map((i) => i.label)).toEqual([
    "Open ANNA",
    "Settings",
    "Quit",
  ]);

  // 8) Dispose sends Tray.set(null) (NIM_DELETE) and ignores subsequent updates
  ctrl.dispose();
  expect(snapshots[snapshots.length - 1]).toBeNull();
  const countAfterDispose = snapshots.length;
  isRunning.set(true);
  expect(snapshots.length).toBe(countAfterDispose);
  setDesktopWindowVisible(true);
});

test("trayController: compact 3-item menu in zh/en omits status rows and enforces narrow label budget", () => {
  const expectedByLocale: Record<LocaleId, readonly string[]> = {
    zh: ["打开 ANNA", "设置", "退出"],
    en: ["Open ANNA", "Settings", "Quit"],
  };

  for (const loc of ["zh", "en"] as const) {
    let openCalls = 0;
    let settingsCalls = 0;
    let quitCalls = 0;

    const menu = buildTrayMenu(loc, {
      onShowMainWindow: () => {
        openCalls += 1;
      },
      onOpenSettings: () => {
        settingsCalls += 1;
      },
      onFullQuit: () => {
        quitCalls += 1;
      },
    });

    // Structure: Open, Settings, separator, Quit (strictly 3 actions, 0 disabled status rows)
    expect(menu.length).toBe(4);
    expect(menu[2]).toEqual({ type: "separator" });

    const actions = extractActionItems(menu);
    expect(actions.map((a) => a.label)).toEqual([...expectedByLocale[loc]]);

    for (const item of actions) {
      expect(item.disabled).toBeUndefined();
      expect(item.shortcut).toBeUndefined();
      expect(item.submenu).toBeUndefined();
      expect(typeof item.label).toBe("string");
      expect(item.label!.length).toBeGreaterThan(0);
      expect(item.label!.length).toBeLessThanOrEqual(TRAY_MENU_MAX_LABEL_LENGTH);
    }

    actions[0]?.onSelect?.();
    actions[1]?.onSelect?.();
    actions[2]?.onSelect?.();
    expect(openCalls).toBe(1);
    expect(settingsCalls).toBe(1);
    expect(quitCalls).toBe(1);
  }
});

test("trayController: default Prod & DEV icon sets provide distinct static idle/running assets", () => {
  expect(PROD_TRAY_ICONS.idle).toBeDefined();
  expect(PROD_TRAY_ICONS.running).toBeDefined();
  expect(PROD_TRAY_ICONS.idle).not.toBe(PROD_TRAY_ICONS.running);

  expect(DEV_TRAY_ICONS.idle).toBeDefined();
  expect(DEV_TRAY_ICONS.running).toBeDefined();
  expect(DEV_TRAY_ICONS.idle).not.toBe(DEV_TRAY_ICONS.running);
});

test("trayController: tooltip safely truncates long project/worker labels below 128 UTF-16 units", () => {
  const longNames = [
    "SUPER-LONG-WORKER-CODE-ALPHA-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "SUPER-LONG-WORKER-CODE-BETA-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "SUPER-LONG-WORKER-CODE-GAMMA-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  ];
  const tip = buildTrayTooltip({
    locale: "zh",
    isDevMode: true,
    runningTaskLabels: longNames,
  });
  expect(tip.length).toBeLessThanOrEqual(TRAY_MAX_TOOLTIP_UTF16);
  expect(tip.length).toBeLessThan(128);
  expect(tip.endsWith("…")).toBe(true);

  const emojiStr = "😀".repeat(80);
  const trunc = truncateTrayTooltip(emojiStr, 25);
  expect(trunc.length).toBeLessThanOrEqual(25);
  expect(trunc.endsWith("…")).toBe(true);
});
