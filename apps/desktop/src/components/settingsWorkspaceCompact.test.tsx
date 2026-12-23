import { expect, open, test } from "nsh/test";
import { formatProviderVersionLabel } from "./SettingsPane";

function centerY(box: { y: number; height: number }): number {
  return box.y + box.height / 2;
}

function assertSameRowNoOverlap(
  label: { x: number; y: number; width: number; height: number },
  control: { x: number; y: number; width: number; height: number },
) {
  expect(Math.abs(centerY(label) - centerY(control))).toBeLessThanOrEqual(8);
  expect(label.x + label.width).toBeLessThanOrEqual(control.x + 1);
}

function assertNoOverlapAndInsideCard(
  label: { x: number; y: number; width: number; height: number },
  control: { x: number; y: number; width: number; height: number },
  card: { x: number; y: number; width: number; height: number },
) {
  const sameRow = Math.abs(centerY(label) - centerY(control)) <= 8;
  if (sameRow) {
    expect(label.x + label.width).toBeLessThanOrEqual(control.x + 1);
  } else {
    expect(label.y + label.height).toBeLessThanOrEqual(control.y + 1);
  }
  expect(control.x).toBeGreaterThanOrEqual(card.x - 1);
  expect(control.x + control.width).toBeLessThanOrEqual(card.x + card.width + 1);
}

test("Settings -> Workspace renders all segmented controls and user display name inline with compact controls and right alignment", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  const cardAppearance = app.layout("id:settings-ws-card-appearance")!;
  const cardLayout = app.layout("id:settings-ws-card-layout")!;
  const cardInteraction = app.layout("id:settings-ws-card-interaction")!;
  const cardSession = app.layout("id:settings-ws-card-session")!;
  const cardGuardrails = app.layout("id:settings-ws-card-guardrails")!;
  expect(cardAppearance).not.toBeNull();
  expect(cardLayout).not.toBeNull();
  expect(cardInteraction).not.toBeNull();
  expect(cardSession).not.toBeNull();
  expect(cardGuardrails).not.toBeNull();
  // P2-1: Interface Language sits upfront above Theme Studio, and Layout/Font/Motion sits in its own card below
  const langRowBox = app.layout("id:settings-row-language")!;
  const studioBox = app.layout("id:settings-theme-studio")!;
  expect(langRowBox.y).toBeLessThan(studioBox.y);
  expect(cardLayout.y).toBeGreaterThanOrEqual(cardAppearance.y + cardAppearance.height - 1);

  // Reference baseline: theme mode, language & numeric steppers (corner radius + font size)
  const themeLabel = app.layout("id:settings-label-theme-mode")!;
  const themeSeg = app.layout("id:settings-seg-theme-mode")!;
  const langLabel = app.layout("id:settings-label-language")!;
  const langSeg = app.layout("id:settings-seg-language")!;
  const radiusLabel = app.layout("id:settings-label-corner-radius")!;
  const radiusHint = app.layout("id:settings-hint-corner-radius")!;
  const radiusStepper = app.layout("id:settings-corner-radius-stepper")!;
  const radiusRow = app.layout("id:settings-row-corner-radius")!;
  const fontLabel = app.layout("id:settings-label-font-size-delta")!;
  const fontHint = app.layout("id:settings-hint-font-size-delta")!;
  const fontStepper = app.layout("id:settings-font-size-stepper")!;
  const fontRow = app.layout("id:settings-row-font-size-delta")!;
  assertSameRowNoOverlap(themeLabel, themeSeg);
  assertSameRowNoOverlap(langLabel, langSeg);
  assertSameRowNoOverlap(radiusLabel, radiusStepper);
  assertSameRowNoOverlap(fontLabel, fontStepper);
  // C-093: both `圆角半径` range hint (`0~16 px`) and `字号增量` hint sit inline on the SAME row to the right of their titles
  expect(radiusHint && fontHint && radiusRow && fontRow).toBeTruthy();
  assertSameRowNoOverlap(radiusLabel, radiusHint);
  assertSameRowNoOverlap(radiusHint, radiusStepper);
  assertSameRowNoOverlap(fontLabel, fontHint);
  assertSameRowNoOverlap(fontHint, fontStepper);
  expect(Math.abs(radiusRow.height - fontRow.height)).toBeLessThanOrEqual(2);
  expect(app.texts().join("\n")).toContain("0~16 px");

  const baselineRightEdge = themeSeg.x + themeSeg.width;
  expect(Math.abs(langSeg.x + langSeg.width - baselineRightEdge)).toBeLessThanOrEqual(2);
  expect(Math.abs(radiusStepper.x + radiusStepper.width - baselineRightEdge)).toBeLessThanOrEqual(2);
  expect(Math.abs(fontStepper.x + fontStepper.width - baselineRightEdge)).toBeLessThanOrEqual(2);
  expect(Math.abs(radiusStepper.width - fontStepper.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(radiusStepper.height - fontStepper.height)).toBeLessThanOrEqual(1);

  // Converted controls: busy-send, file-click, user-name, permission, ide
  const inlinePairs: readonly {
    labelId: string;
    controlId: string;
    card: { x: number; y: number; width: number; height: number };
  }[] = [
    { labelId: "id:settings-label-busy-send", controlId: "id:settings-seg-busy-send", card: cardInteraction },
    { labelId: "id:settings-label-file-click", controlId: "id:settings-seg-file-click", card: cardInteraction },
    { labelId: "id:settings-label-user-name", controlId: "id:settings-user-name-box", card: cardSession },
    { labelId: "id:settings-label-permission", controlId: "id:settings-seg-permission", card: cardGuardrails },
    { labelId: "id:settings-label-ide", controlId: "id:settings-seg-ide", card: cardGuardrails },
  ];

  for (const pair of inlinePairs) {
    const label = app.layout(pair.labelId)!;
    const control = app.layout(pair.controlId)!;
    expect(label).not.toBeNull();
    expect(control).not.toBeNull();

    // Inline on the same row, non-overlapping, compact (not full card width), and right-aligned with top segmented controls
    assertSameRowNoOverlap(label, control);
    expect(control.width).toBeLessThan(pair.card.width - 40);
    expect(Math.abs(control.x + control.width - baselineRightEdge)).toBeLessThanOrEqual(2);
    expect(control.x + control.width).toBeLessThanOrEqual(pair.card.x + pair.card.width + 1);
  }

  // Interaction checks on converted controls
  await app.press("id:settings-busy-send-steer");
  await app.press("id:settings-file-click-open");
  await app.press("id:guardrail-perm-askOnWrite");
  await app.press("id:guardrail-ide-cursor");
  await app.type("id:settings-user-name-input", "VILLA");
  await app.submit("id:settings-user-name-input");
  expect(app.value("id:settings-user-name-input")).toBe("VILLA");
});

test("Settings -> Workspace wraps gracefully without overlap or overflow on narrow right pane", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 960,
    height: 800,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  const cardInteraction = app.layout("id:settings-ws-card-interaction")!;
  const cardSession = app.layout("id:settings-ws-card-session")!;
  const cardGuardrails = app.layout("id:settings-ws-card-guardrails")!;

  const pairs = [
    { labelId: "id:settings-label-busy-send", controlId: "id:settings-seg-busy-send", card: cardInteraction },
    { labelId: "id:settings-label-file-click", controlId: "id:settings-seg-file-click", card: cardInteraction },
    { labelId: "id:settings-label-user-name", controlId: "id:settings-user-name-box", card: cardSession },
    { labelId: "id:settings-label-permission", controlId: "id:settings-seg-permission", card: cardGuardrails },
    { labelId: "id:settings-label-ide", controlId: "id:settings-seg-ide", card: cardGuardrails },
  ];

  for (const pair of pairs) {
    const label = app.layout(pair.labelId)!;
    const control = app.layout(pair.controlId)!;
    expect(label).not.toBeNull();
    expect(control).not.toBeNull();
    assertNoOverlapAndInsideCard(label, control, pair.card);
  }
});

test("Settings -> Providers collapsed cards have strictly symmetric vertical padding and never render 'vnot installed'", async () => {
  // Pure version formatter never prefixes 'v' onto 'not installed' or non-numeric strings
  expect(formatProviderVersionLabel("2.1.76", "zh")).toBe("v2.1.76");
  expect(formatProviderVersionLabel("v2.1.76", "en")).toBe("v2.1.76");
  expect(formatProviderVersionLabel("not installed", "zh")).toBe("未安装");
  expect(formatProviderVersionLabel("not installed", "en")).toBe("not installed");
  expect(formatProviderVersionLabel("", "en")).toBe("not installed");

  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 860,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-providers");

  for (const id of ["claude", "antigravity", "codex", "opencode"]) {
    const card = app.layout(`id:provider-card-${id}`);
    const header = app.layout(`id:provider-card-header-${id}`);
    expect(card && header).toBeTruthy();
    if (card && header) {
      const topPad = header.y - card.y;
      const bottomPad = card.y + card.height - (header.y + header.height);
      expect(Math.abs(topPad - bottomPad)).toBeLessThanOrEqual(1);
    }
  }
  expect(app.texts().join("\n")).not.toContain("vnot installed");
});
