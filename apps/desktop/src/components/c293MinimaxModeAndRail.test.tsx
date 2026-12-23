import { expect, open, test } from "nsh/test";
import { en, zh } from "../i18n";

function centerX(box: { x: number; width: number }): number {
  return box.x + box.width / 2;
}

test("C-293 · Composer mode picker i18n keys align across zh/en with zero CJK leaks in en", () => {
  const keys = [
    "composer.modePickerA11y",
    "composer.modePickerTitle",
    "composer.modePickerTooltip",
  ] as const;
  for (const key of keys) {
    expect(typeof zh[key]).toBe("string");
    expect(zh[key].trim().length).toBeGreaterThan(0);
    expect(typeof en[key]).toBe("string");
    expect(en[key].trim().length).toBeGreaterThan(0);
    expect(/[\u4e00-\u9fff]/.test(en[key])).toBe(false);
  }
});

test("C-293 · MiniMax Code + Composer dynamic work mode menu + Sidebar rail Solar icon reorganization", async () => {
  const app = await open("./c293MinimaxModeAndRail.fixture.tsx", {
    width: 1440,
    height: 920,
    platform: "windows",
    reducedMotion: true,
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  await app.waitUntil(() => app.layout("id:composer-mode-picker-btn") !== null);

  const switchRpcs = () =>
    app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
      .filter((d) => d.method === "chat.switchCli");

  // 1. Composer is decluttered: SideChat & Visual Review buttons are removed from Composer toolbar
  expect(app.layout("id:composer-side-btn")).toBeNull();
  expect(app.layout("id:composer-visual-review-btn")).toBeNull();

  // 2. Sidebar tool rail exact 7-icon vertical order & shared horizontal center axis:
  //    会话 -> SideChat -> 定时任务 -> Hooks -> 记忆 -> 批注预览 -> 终端
  const railOrder = [
    "stage-tab-chat",
    "rail-sidechat-btn",
    "stage-tab-automations",
    "stage-tab-hooks",
    "stage-tab-memory",
    "rail-visual-review-btn",
    "stage-tab-terminal",
  ] as const;
  const boxes = railOrder.map((id) => {
    const b = app.layout(`id:${id}`);
    expect(b).not.toBeNull();
    return b!;
  });
  const axisX = centerX(boxes[0]!);
  for (let i = 0; i < boxes.length; i++) {
    expect(boxes[i]!.width).toBe(32);
    expect(boxes[i]!.height).toBe(32);
    expect(Math.abs(centerX(boxes[i]!) - axisX)).toBeLessThanOrEqual(0.5);
    if (i > 0) {
      expect(boxes[i]!.y).toBeGreaterThan(boxes[i - 1]!.y + boxes[i - 1]!.height - 1);
    }
  }

  // 3. MiniMax Code starts in Coding Mode and exposes Coding / Work / Plan in Composer mode popover
  expect(app.texts().join("\n")).toContain("MiniMax M2.5");
  expect(app.texts().join("\n")).toContain("Coding 模式");

  await app.press("id:composer-mode-picker-btn");
  await app.waitUntil(() => app.layout("id:composer-mode-picker-panel") !== null);
  expect(app.layout("id:composer-mode-opt-code")).not.toBeNull();
  expect(app.layout("id:composer-mode-opt-work")).not.toBeNull();
  expect(app.layout("id:composer-mode-opt-plan")).not.toBeNull();

  // Switch MiniMax Code to Work Mode -> emits chat.switchCli with workMode="work"
  await app.press("id:composer-mode-opt-work");
  await app.waitUntil(() => app.layout("id:composer-mode-picker-panel") === null);
  expect(app.texts().join("\n")).toContain("Work 模式");
  expect(switchRpcs().some((r) => r.params?.cli === "minimax" && r.params?.workMode === "work")).toBe(true);

  // Switch MiniMax Code to Plan Mode -> emits chat.switchCli with workMode="plan"
  await app.press("id:composer-mode-picker-btn");
  await app.waitUntil(() => app.layout("id:composer-mode-opt-plan") !== null);
  await app.press("id:composer-mode-opt-plan");
  await app.waitUntil(() => app.layout("id:composer-mode-picker-panel") === null);
  expect(app.texts().join("\n")).toContain("Plan 模式");
  expect(switchRpcs().some((r) => r.params?.cli === "minimax" && r.params?.workMode === "plan")).toBe(true);

  // 4. OpenCode dynamically switches mode menu to Build / Plan
  await app.press("id:fix-cli-opencode");
  await app.waitUntil(() => app.texts().join("\n").includes("Build 模式"));
  await app.press("id:composer-mode-picker-btn");
  await app.waitUntil(() => app.layout("id:composer-mode-opt-build") !== null);
  expect(app.layout("id:composer-mode-opt-build")).not.toBeNull();
  expect(app.layout("id:composer-mode-opt-plan")).not.toBeNull();
  expect(app.layout("id:composer-mode-opt-work")).toBeNull();
  await app.press("id:composer-mode-opt-plan");
  await app.waitUntil(() => app.layout("id:composer-mode-picker-panel") === null);

  // 5. Antigravity dynamically switches mode menu to Default / Accept Edits / Auto / Plan
  await app.press("id:fix-cli-antigravity");
  await app.waitUntil(() => app.layout("id:composer-mode-picker-btn") !== null);
  await app.press("id:composer-mode-picker-btn");
  await app.waitUntil(() => app.layout("id:composer-mode-opt-accept-edits") !== null);
  expect(app.layout("id:composer-mode-opt-default")).not.toBeNull();
  expect(app.layout("id:composer-mode-opt-auto")).not.toBeNull();
  expect(app.layout("id:composer-mode-opt-plan")).not.toBeNull();
  await app.press("id:composer-mode-opt-default");
  await app.waitUntil(() => app.layout("id:composer-mode-picker-panel") === null);

  // 6. Grok / Codex / Pi have NO native work modes -> mode menu button hides completely
  for (const noModeBtn of ["fix-cli-grok", "fix-cli-codex", "fix-cli-pi"] as const) {
    await app.press(`id:${noModeBtn}`);
    await app.waitUntil(() => app.layout("id:composer-mode-picker-btn") === null);
    expect(app.layout("id:composer-mode-picker-btn")).toBeNull();
  }

  // Switch back to MiniMax Code & test Sidebar rail SideChat + Annotation Preview actions
  await app.press("id:fix-cli-minimax");
  await app.waitUntil(() => app.layout("id:composer-mode-picker-btn") !== null);

  await app.press("id:rail-sidechat-btn");
  await app.waitUntil(() => app.layout("id:side-chat-pane") !== null);
  await app.press("id:side-pane-close-btn");
  await app.waitUntil(() => app.layout("id:side-chat-pane") === null);

  await app.press("id:rail-visual-review-btn");
  await app.waitUntil(() => app.layout("id:visual-review-modal") !== null);
  await app.press("id:visual-review-modal-close");
  await app.waitUntil(() => app.layout("id:visual-review-modal") === null);
});
