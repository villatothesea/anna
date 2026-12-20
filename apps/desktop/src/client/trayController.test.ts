import { batch, signal } from "nsh";
import { expect, test } from "nsh/test";
import type { TrayModule, TrayOptions } from "nsh/desktop";
import type { LocaleId } from "../../../../packages/shared/src/domain";
import {
  buildTrayTooltip,
  createTrayController,
  DEV_TRAY_ICONS,
  PROD_TRAY_ICONS,
  TRAY_MAX_TOOLTIP_UTF16,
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
  let exitUiCalls = 0;
  let fullQuitCalls = 0;

  const ctrl = createTrayController({
    isRunning,
    runningTaskLabels: runningLabels,
    locale,
    isDevMode,
    onShowMainWindow: () => {
      showCalls += 1;
    },
    onExitUiOnly: () => {
      exitUiCalls += 1;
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

  // 6) Click & context menu callbacks wire cleanly
  const latest = snapshots[snapshots.length - 1]!;
  latest.onClick?.({ bounds: null });
  expect(showCalls).toBe(1);
  const items = (latest.menu ?? []).filter(
    (m): m is Exclude<NonNullable<typeof m>, false | { type: "separator" }> =>
      Boolean(m) && !("type" in (m as object)),
  );
  items[0]?.onSelect?.(); // Show main window
  expect(showCalls).toBe(2);
  items[2]?.onSelect?.(); // Exit UI only
  expect(exitUiCalls).toBe(1);
  items[3]?.onSelect?.(); // Full quit
  expect(fullQuitCalls).toBe(1);

  // 7) Dispose sends Tray.set(null) (NIM_DELETE) and ignores subsequent updates
  ctrl.dispose();
  expect(snapshots[snapshots.length - 1]).toBeNull();
  const countAfterDispose = snapshots.length;
  isRunning.set(true);
  expect(snapshots.length).toBe(countAfterDispose);
  setDesktopWindowVisible(true);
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
