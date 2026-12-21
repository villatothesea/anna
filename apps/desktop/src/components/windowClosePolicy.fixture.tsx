import { host, mount } from "nsh";
import type { CloseReason, TrayModule, TrayOptions, WindowRef } from "nsh/desktop";
import "../client/registerDemoFixtures";
import { createAnnaStore } from "../client/annaClient";
import { WorkbenchShell } from "../WorkbenchApp";

const store = createAnnaStore({ demoMode: true });
let closeHandler: ((reason: CloseReason) => void) | null = null;
let lastTrayOpts: TrayOptions | null = null;
let trayDisposeCount = 0;

const fakeWindow = {
  id: "main",
  main: true,
  parent: null,
  show: () => {
    host.post("anna.rpc", { method: "__test_close_event", params: { kind: "win_show" } });
  },
  hide: () => {
    host.post("anna.rpc", { method: "__test_close_event", params: { kind: "hide" } });
  },
  focus: () => {
    host.post("anna.rpc", { method: "__test_close_event", params: { kind: "win_focus" } });
  },
  close: () => {
    host.post("anna.rpc", { method: "__test_close_event", params: { kind: "win_close" } });
  },
  on: () => () => {},
} as unknown as WindowRef;

const fakeTray: TrayModule = {
  set(opts) {
    if (opts === null) {
      trayDisposeCount += 1;
      host.post("anna.rpc", {
        method: "__test_close_event",
        params: { kind: "tray_disposed", count: trayDisposeCount },
      });
    }
    lastTrayOpts = opts;
  },
};

function getTrayMenuItems() {
  return (lastTrayOpts?.menu ?? []).filter(
    (m): m is Exclude<NonNullable<typeof m>, false | { type: "separator" }> =>
      Boolean(m) && !("type" in (m as object)),
  );
}

host.on("close.trigger", (data) => {
  const reason = ((data as { reason?: CloseReason })?.reason ?? "closeButton") as CloseReason;
  closeHandler?.(reason);
});

host.on("tray.trigger", (data) => {
  const action = (data as { action?: "click" | "show" | "settings" | "full_quit" })?.action;
  if (action === "click") {
    lastTrayOpts?.onClick?.({ bounds: null });
    return;
  }
  const items = getTrayMenuItems();
  if (action === "show") items[0]?.onSelect?.();
  else if (action === "settings") items[1]?.onSelect?.();
  else if (action === "full_quit") items[2]?.onSelect?.();
});

host.on("close.setAction", (data) => {
  const action = (data as { action?: "minimize_to_tray" | "close_directly" })?.action;
  if (action === "minimize_to_tray" || action === "close_directly") {
    store.setCloseWindowAction(action);
  }
});

host.on("close.stopAllRunning", () => {
  for (const p of store.projects()) {
    for (const a of p.agents) {
      if (a.status === "running") {
        store.stopSubAgent(p.id, a.id);
      }
    }
  }
});

mount(() => (
  <WorkbenchShell
    demoMode
    store={store}
    skipAutoConnect
    getMainWindow={() => fakeWindow}
    trayModule={fakeTray}
    registerCloseHandler={(h) => {
      closeHandler = h;
    }}
    onQuitApp={() => {
      host.post("anna.rpc", { method: "__test_close_event", params: { kind: "quit_ui_only" } });
    }}
    onShutdownAll={(confirmInterruptRunning) => {
      host.post("anna.rpc", {
        method: "__test_close_event",
        params: { kind: "shutdown_all", confirmInterruptRunning },
      });
    }}
  />
));
