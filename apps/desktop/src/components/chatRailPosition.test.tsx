import { expect, open, test } from "nsh/test";
import { en, zh } from "../i18n";

function centerX(box: { x: number; width: number }): number {
  return box.x + box.width / 2;
}

function centerY(box: { y: number; height: number }): number {
  return box.y + box.height / 2;
}

test("chatRailPosition i18n keys stay aligned across zh and en with zero CJK leaks in en", () => {
  const keys = [
    "settings.chatRailPositionLabel",
    "settings.chatRailPositionLeft",
    "settings.chatRailPositionRight",
    "stage.railMoveLeft",
    "stage.railMoveRight",
  ] as const;
  for (const key of keys) {
    expect(typeof zh[key]).toBe("string");
    expect(zh[key].trim().length).toBeGreaterThan(0);
    expect(typeof en[key]).toBe("string");
    expect(en[key].trim().length).toBeGreaterThan(0);
    expect(/[\u4e00-\u9fff]/.test(en[key])).toBe(false);
  }
});

test("chatRailPosition: switches vertical tool & minimap rail between right and left with mirrored ticks, tooltips, context menu, persistence, and i18n", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  await app.wait(60);

  const rpcUpdates = () =>
    app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
      .filter((d) => d.method === "settings.update");

  // 1) Default "right" mode geometry: rail is strictly to the right of message stream & tab body (no overlap)
  const railRight = app.layout("id:center-stage-right-rail")!;
  const tabBodyRight = app.layout("id:stage-tab-body")!;
  const streamRight = app.layout("id:chat-stream-column")!;
  expect(railRight).not.toBeNull();
  expect(tabBodyRight).not.toBeNull();
  expect(streamRight).not.toBeNull();
  expect(railRight.x).toBeGreaterThanOrEqual(tabBodyRight.x + tabBodyRight.width - 1);
  expect(railRight.x).toBeGreaterThanOrEqual(streamRight.x + streamRight.width - 1);

  // Minimap is mounted inside the right rail and its ticks share the exact horizontal center axis of the 5 tool buttons above
  const minimapRight = app.layout("id:chat-minimap")!;
  const tabChatRight = app.layout("id:stage-tab-chat")!;
  const tabTermRight = app.layout("id:stage-tab-terminal")!;
  expect(minimapRight).not.toBeNull();
  expect(tabChatRight).not.toBeNull();
  expect(tabTermRight).not.toBeNull();
  expect(minimapRight.x).toBeGreaterThanOrEqual(railRight.x - 1);
  expect(minimapRight.x + minimapRight.width).toBeLessThanOrEqual(railRight.x + railRight.width + 1);

  const line1Right = app.layout("id:chat-minimap-tick-line-gm-1")!;
  const line2Right = app.layout("id:chat-minimap-tick-line-gm-2")!;
  expect(line1Right).not.toBeNull();
  expect(line2Right).not.toBeNull();
  const rightAxisX = centerX(tabChatRight);
  expect(Math.abs(centerX(tabTermRight) - rightAxisX)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(centerX(line1Right) - rightAxisX)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(centerX(line2Right) - rightAxisX)).toBeLessThanOrEqual(0.5);

  // Hover tick in right mode -> tooltip appears on the LEFT of the rail
  await app.hover("id:chat-minimap-tick-gm-1");
  await app.wait(40);
  const tooltipRightMode = app.layout("id:chat-minimap-tooltip-gm-1")!;
  expect(tooltipRightMode).not.toBeNull();
  expect(tooltipRightMode.x + tooltipRightMode.width).toBeLessThanOrEqual(railRight.x + 2);
  await app.hover("id:chat-stream-column");
  await app.wait(30);

  // 2) Open Settings -> Workspace -> Appearance & Layout and verify segmented switch layout + zh copy
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  await app.wait(40);

  const cardAppearance = app.layout("id:settings-ws-card-appearance")!;
  const rowPos = app.layout("id:settings-row-chat-rail-position")!;
  const labelPos = app.layout("id:settings-label-chat-rail-position")!;
  const segPos = app.layout("id:settings-seg-chat-rail-position")!;
  expect(cardAppearance && rowPos && labelPos && segPos).toBeTruthy();
  expect(Math.abs(centerY(labelPos) - centerY(segPos))).toBeLessThanOrEqual(8);
  expect(labelPos.x + labelPos.width).toBeLessThanOrEqual(segPos.x + 1);
  expect(segPos.x + segPos.width).toBeLessThanOrEqual(cardAppearance.x + cardAppearance.width + 1);

  const zhScreenTexts = app.texts();
  expect(zhScreenTexts).toContain("会话工具轨道");
  expect(zhScreenTexts).toContain("左侧");
  expect(zhScreenTexts).toContain("右侧");

  // 3) Click "左侧" -> persists via settings.update RPC + local storage and mirrors rail to left edge of CenterStage
  await app.press("id:settings-chat-rail-left");
  await app.wait(50);

  expect(rpcUpdates().some((c) => c.params?.chatRailPosition === "left")).toBe(true);
  expect(app.storage()["anna.layout.chatRailPosition"]).toBe("left");

  const railLeft = app.layout("id:center-stage-right-rail")!;
  const tabBodyLeft = app.layout("id:stage-tab-body")!;
  const streamLeft = app.layout("id:chat-stream-column")!;
  expect(railLeft.x + railLeft.width).toBeLessThanOrEqual(tabBodyLeft.x + 1);
  expect(railLeft.x + railLeft.width).toBeLessThanOrEqual(streamLeft.x + 1);

  // Minimap tick lines in left mode stay strictly centered on the exact horizontal center axis of the 5 tool buttons above
  const tabChatLeft = app.layout("id:stage-tab-chat")!;
  const tabTermLeft = app.layout("id:stage-tab-terminal")!;
  const line1Left = app.layout("id:chat-minimap-tick-line-gm-1")!;
  const line2Left = app.layout("id:chat-minimap-tick-line-gm-2")!;
  expect(tabChatLeft).not.toBeNull();
  expect(tabTermLeft).not.toBeNull();
  expect(line1Left).not.toBeNull();
  expect(line2Left).not.toBeNull();
  const leftAxisX = centerX(tabChatLeft);
  expect(Math.abs(centerX(tabTermLeft) - leftAxisX)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(centerX(line1Left) - leftAxisX)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(centerX(line2Left) - leftAxisX)).toBeLessThanOrEqual(0.5);

  // Hover tick in left mode -> tooltip appears on the RIGHT of the rail
  await app.hover("id:chat-minimap-tick-gm-1");
  await app.wait(40);
  const tooltipLeftMode = app.layout("id:chat-minimap-tooltip-gm-1")!;
  expect(tooltipLeftMode).not.toBeNull();
  expect(tooltipLeftMode.x).toBeGreaterThanOrEqual(railLeft.x + railLeft.width - 2);
  await app.hover("id:chat-stream-column");
  await app.wait(30);

  // 4) Right-click rail in left mode -> shows "移到右侧", clicking moves rail back to right & emits RPC
  await app.rightClick("id:center-stage-right-rail");
  await app.wait(30);
  expect(app.layout("id:ctx-chat-rail-move-right")).not.toBeNull();
  expect(app.texts()).toContain("移到右侧");

  await app.press("id:ctx-chat-rail-move-right");
  await app.wait(50);
  expect(rpcUpdates().some((c) => c.params?.chatRailPosition === "right")).toBe(true);
  expect(app.storage()["anna.layout.chatRailPosition"]).toBe("right");

  const railBackRight = app.layout("id:center-stage-right-rail")!;
  const tabBodyBackRight = app.layout("id:stage-tab-body")!;
  expect(railBackRight.x).toBeGreaterThanOrEqual(tabBodyBackRight.x + tabBodyBackRight.width - 1);

  // 5) Switch locale to English -> verify English labels & context menu ("Move to Left"), zero hardcoded Chinese
  await app.press("id:settings-lang-en");
  await app.wait(40);
  const enTexts = app.texts();
  expect(enTexts).toContain("Session Tool Rail");
  expect(enTexts).toContain("Left");
  expect(enTexts).toContain("Right");

  await app.rightClick("id:center-stage-right-rail");
  await app.wait(30);
  expect(app.layout("id:ctx-chat-rail-move-left")).not.toBeNull();
  expect(app.texts()).toContain("Move to Left");

  await app.press("id:ctx-chat-rail-move-left");
  await app.wait(50);
  const railFinalLeft = app.layout("id:center-stage-right-rail")!;
  const tabBodyFinalLeft = app.layout("id:stage-tab-body")!;
  expect(railFinalLeft.x + railFinalLeft.width).toBeLessThanOrEqual(tabBodyFinalLeft.x + 1);
});
