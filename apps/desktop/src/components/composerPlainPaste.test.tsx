import { expect, open, test } from "nsh/test";
import { FONT_SANS } from "../theme/nord";
import {
  extractPlainPasteText,
  inferCaretAfterChange,
  sanitizePlainPasteText,
  splicePlainTextAtSelection,
} from "./ChatView";

test("extractPlainPasteText strips HTML styles, invisible chars, NBSP and normalizes line breaks", () => {
  expect(
    extractPlainPasteText({
      text: "Growth\u200BField\u00A0v2\r\nNext",
      html: '<span style="font-family: Segoe UI; font-weight: 700">GrowthField</span>',
    }),
  ).toBe("GrowthField v2\nNext");

  expect(
    extractPlainPasteText({
      text: "",
      html: '<div style="font-family: Microsoft YaHei UI"><span style="font-size:18px">GrowthField</span>&nbsp;&amp;&nbsp;<b>ANNA</b></div>',
    }),
  ).toBe("GrowthField & ANNA\n");

  expect(sanitizePlainPasteText("\uFEFF\u202AGrowthField\u202C\u00AD")).toBe("GrowthField");
});

test("splicePlainTextAtSelection & inferCaretAfterChange handle append, middle insert, and range replacement", () => {
  expect(splicePlainTextAtSelection("ANNA ", "GrowthField", { start: 5, end: 5 })).toEqual({
    value: "ANNA GrowthField",
    caret: 16,
  });

  expect(splicePlainTextAtSelection("ANNA old!", "GrowthField", { start: 5, end: 8 })).toEqual({
    value: "ANNA GrowthField!",
    caret: 16,
  });

  expect(inferCaretAfterChange("ANNA", "ANNA ")).toBe(5);
  expect(inferCaretAfterChange("ANNA foo", "ANNA barfoo")).toBe(8);
  expect(inferCaretAfterChange("abcde", "abde")).toBe(2);
});

test("Desktop Composer pastes plain text only (pasteBehavior='report'), strips rich HTML font styles, and keeps uniform FONT_SANS", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.type("id:chat-composer-input", "ANNA ");
  expect(app.value("id:chat-composer-input")).toBe("ANNA ");

  // Simulate copying a styled English word ("GrowthField") from an ANNA message and pasting it
  await app.paste("id:chat-composer-input", {
    text: "Growth\u200BField",
    html: '<span style="font-family: Segoe UI, sans-serif; font-size: 16px; font-weight: 700">GrowthField</span>',
  });
  expect(app.value("id:chat-composer-input")).toBe("ANNA GrowthField");

  // HTML-only rich payload also strips all tags/fonts cleanly into plain text
  await app.paste("id:chat-composer-input", {
    html: '<strong style="font-family: Arial">&nbsp;check</strong>',
  });
  expect(app.value("id:chat-composer-input")).toBe("ANNA GrowthField check");

  // Input retains uniform FONT_SANS (Helix Mono, ...) & 14px base size without rich-text drift
  const inputStyle = app.viewStyle("id:chat-composer-input") as Record<string, unknown> | null;
  expect(inputStyle).not.toBeNull();
  if (inputStyle?.fontFamily !== undefined) {
    expect(String(inputStyle.fontFamily)).toBe(FONT_SANS);
  }
  if (inputStyle?.fontSize !== undefined) {
    expect(Number(inputStyle.fontSize)).toBe(14);
  }

  // Pasting a Windows file path turns into an attachment chip without leaking the path into text
  await app.paste("id:chat-composer-input", {
    text: "C:\\workspace\\project\\apps\\desktop\\src\\assets\\anna-icon.png",
  });
  expect(app.value("id:chat-composer-input")).toBe("ANNA GrowthField check");
  expect(app.layout("id:composer-attachments-bar")).not.toBeNull();
});
