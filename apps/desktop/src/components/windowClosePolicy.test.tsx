import { expect, open, test } from "nsh/test";
import { resolveMainWindowCloseDecision } from "./CloseConfirmModals";

test("windowClosePolicy: pure decision matrix matches minimize_to_tray & smart close_directly", () => {
  expect(resolveMainWindowCloseDecision("minimize_to_tray", 0)).toBe("hide_to_tray");
  expect(resolveMainWindowCloseDecision("minimize_to_tray", 3)).toBe("hide_to_tray");
  expect(resolveMainWindowCloseDecision("close_directly", 0)).toBe("full_quit_direct");
  expect(resolveMainWindowCloseDecision("close_directly", 2)).toBe("prompt_active_tasks");
});

test("windowClosePolicy: Settings -> Workspace Card 2 renders closeWindowAction toggle & persists via settings.update", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 1600,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  expect(app.layout("id:settings-row-close-action")).not.toBeNull();
  expect(app.layout("id:settings-seg-close-action")).not.toBeNull();

  await app.press("id:settings-close-action-direct");
  const rpcPosts = app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method?: string; params?: Record<string, unknown> });

  const updateCall = rpcPosts.find(
    (c) => c.method === "settings.update" && c.params?.closeWindowAction === "close_directly",
  );
  expect(updateCall).not.toBeUndefined();
});

test("windowClosePolicy: minimize_to_tray hides window; close_directly prompts when tasks active & full-quits when idle", async () => {
  const app = await open("./windowClosePolicy.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  const closeEvents = () =>
    app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method?: string; params?: { kind?: string } })
      .filter((d) => d.method === "__test_close_event")
      .map((d) => d.params?.kind ?? "");

  // 1) Default minimize_to_tray: hides captured WindowRef instead of quitting
  await app.host.send("close.trigger", { reason: "closeButton" });
  await app.wait(20);
  expect(closeEvents()).toEqual(["hide"]);
  expect(app.layout("id:close-active-tasks-modal")).toBeNull();

  // 1b) Tray click restores + focuses the captured WindowRef; Tray "Settings" restores + focuses & opens Settings pane (idempotent)
  await app.host.send("tray.trigger", { action: "click" });
  await app.wait(20);
  expect(closeEvents()).toEqual(["hide", "win_show", "win_focus"]);

  await app.host.send("tray.trigger", { action: "settings" });
  await app.wait(40);
  expect(closeEvents()).toEqual(["hide", "win_show", "win_focus", "win_show", "win_focus"]);
  expect(app.layout("id:right-settings-pane")).not.toBeNull();

  // Triggering tray "Settings" again keeps Settings open (no accidental toggle-off)
  await app.host.send("tray.trigger", { action: "settings" });
  await app.wait(20);
  expect(app.layout("id:right-settings-pane")).not.toBeNull();

  // 1c) Tray "Quit" while tasks are running restores main window & opens FullQuitConfirmModal (cancel dismisses)
  await app.host.send("tray.trigger", { action: "full_quit" });
  await app.wait(20);
  expect(app.layout("id:full-quit-confirm-modal")).not.toBeNull();
  await app.press("id:full-quit-modal-cancel");
  await app.wait(20);
  expect(app.layout("id:full-quit-confirm-modal")).toBeNull();

  const eventsAfterTray = closeEvents();

  // 2) Switch to close_directly while demo workers are running -> shows 3-choice protection modal
  await app.host.send("close.setAction", { action: "close_directly" });
  await app.wait(90); // pass 80ms same-frame debounce
  await app.host.send("close.trigger", { reason: "closeButton" });
  await app.wait(20);
  expect(app.layout("id:close-active-tasks-modal")).not.toBeNull();
  expect(closeEvents()).toEqual(eventsAfterTray);

  // 2a) Primary action: Exit UI Only (does NOT call shutdownAll; disposes tray when actually quitting UI process)
  await app.press("id:close-modal-exit-ui-only");
  await app.wait(20);
  expect(closeEvents()).toEqual([...eventsAfterTray, "tray_disposed", "quit_ui_only"]);

  // 2b) Re-open modal and pick Full Quit -> calls shutdownAll
  await app.wait(90);
  await app.host.send("close.trigger", { reason: "closeButton" });
  await app.wait(20);
  expect(app.layout("id:close-active-tasks-modal")).not.toBeNull();
  await app.press("id:close-modal-full-quit");
  await app.wait(20);
  expect(closeEvents()).toEqual([
    ...eventsAfterTray,
    "tray_disposed",
    "quit_ui_only",
    "shutdown_all",
  ]);

  // 3) Stop all running workers -> close_directly with 0 running tasks executes direct full quit (no modal)
  await app.host.send("close.stopAllRunning", {});
  await app.wait(90);
  await app.host.send("close.trigger", { reason: "closeButton" });
  await app.wait(20);
  expect(app.layout("id:close-active-tasks-modal")).toBeNull();
  expect(closeEvents()).toEqual([
    ...eventsAfterTray,
    "tray_disposed",
    "quit_ui_only",
    "shutdown_all",
    "shutdown_all",
  ]);
});
