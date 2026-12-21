import type { ScrollRef } from "nsh";
import { expect, open, test } from "nsh/test";
import { createComposerInputSync, createComposerScrollSync } from "./ChatView";

test("createComposerInputSync keeps native value prop untouched during user typing and toggles cleanly on programmatic resets", async () => {
  const sync = createComposerInputSync("");
  expect(sync.draft()).toBe("");
  expect(sync.nativeValueProp()).toBeUndefined();
  expect(sync.programmaticPushCount()).toBe(0);

  // Typing 8+ lines never writes back to `nativeValueProp` (zero scroll-offset resets)
  let acc = "";
  for (let i = 1; i <= 9; i += 1) {
    acc = acc ? `${acc}\nLine ${i}` : `Line ${i}`;
    sync.syncFromUserInput(acc);
  }
  expect(sync.draft()).toBe(acc);
  expect(sync.nativeValueProp()).toBeUndefined();
  expect(sync.programmaticPushCount()).toBe(0);

  // First programmatic clear flips undefined -> ""
  sync.setProgrammatic("");
  expect(sync.draft()).toBe("");
  expect(sync.nativeValueProp()).toBe("");
  expect(sync.programmaticPushCount()).toBe(1);

  // Typing again still does not touch `nativeValueProp`
  sync.syncFromUserInput("Second message line 1\nline 2");
  expect(sync.draft()).toBe("Second message line 1\nline 2");
  expect(sync.nativeValueProp()).toBe("");
  expect(sync.programmaticPushCount()).toBe(1);

  // Second consecutive clear toggles "" -> undefined so nsh always commits the clear
  sync.setProgrammatic("");
  expect(sync.draft()).toBe("");
  expect(sync.nativeValueProp()).toBeUndefined();
  expect(sync.programmaticPushCount()).toBe(2);

  // Non-empty programmatic restore (e.g. draft switch / queue edit)
  sync.setProgrammatic("Restored draft");
  expect(sync.draft()).toBe("Restored draft");
  expect(sync.nativeValueProp()).toBe("Restored draft");
  expect(sync.programmaticPushCount()).toBe(3);

  // User edits restored draft without triggering programmatic pushes
  sync.syncFromUserInput("Restored draft + user edit");
  expect(sync.nativeValueProp()).toBe("Restored draft");
  expect(sync.programmaticPushCount()).toBe(3);

  // Restoring the exact same non-empty string bounces via undefined across a tick
  sync.setProgrammatic("Restored draft");
  expect(sync.nativeValueProp()).toBeUndefined();
  await new Promise((r) => setTimeout(r, 10));
  expect(sync.nativeValueProp()).toBe("Restored draft");

  sync.dispose();
});

test("createComposerScrollSync keeps 1-line buffer and scrolls bottom typing line into view without clipping", () => {
  const scrollCalls: number[] = [];
  const fakeScrollRef = {
    scrollTo: (opts: { y?: number }) => {
      if (typeof opts.y === "number") scrollCalls.push(opts.y);
    },
  } as unknown as ScrollRef;

  const ctrl = createComposerScrollSync(() => ({ lineHeight: 22, minLines: 2, maxLines: 6 }));
  ctrl.attachScrollRef(fakeScrollRef);

  // Initial empty state: viewport = 44 (2 lines), input = 66 (2 lines + 1 line buffer), no scrollbar
  expect(ctrl.viewportHeight()).toBe(44);
  expect(ctrl.inputHeight()).toBe(66);
  expect(ctrl.canScroll()).toBe(false);
  expect(ctrl.scrollY()).toBe(0);

  // Typing lines 1..6: smooth viewport growth up to 132, zero premature scrolling
  for (let line = 1; line <= 6; line += 1) {
    const caretTop = (line - 1) * 22;
    ctrl.onCaretMove(caretTop, 22);
    ctrl.onContentSizeChange(line * 22, { caretAtEnd: true });
    expect(ctrl.viewportHeight()).toBe(Math.max(44, line * 22));
    expect(ctrl.inputHeight()).toBe(Math.max(44, line * 22) + 22);
    expect(ctrl.scrollY()).toBe(0);
  }
  expect(ctrl.canScroll()).toBe(false);

  // Stray wheel scroll while content <= maxHeight is clamped right back to 0
  ctrl.onUserScroll(18);
  expect(ctrl.scrollY()).toBe(0);

  // Line 7..9: caret immediately scrolls outer viewport so active bottom line is 100% inside [scrollY, scrollY + 132]
  for (let line = 7; line <= 9; line += 1) {
    const caretTop = (line - 1) * 22;
    ctrl.onCaretMove(caretTop, 22);
    expect(ctrl.scrollY()).toBe(line * 22 - 132);
    expect(caretTop + 22).toBeLessThanOrEqual(ctrl.scrollY() + ctrl.viewportHeight());
    ctrl.onContentSizeChange(line * 22, { caretAtEnd: true });
    expect(ctrl.viewportHeight()).toBe(132);
    expect(ctrl.inputHeight()).toBe(line * 22 + 22);
    expect(ctrl.canScroll()).toBe(true);
  }

  // Moving caret back to line 1 scrolls viewport back to top
  ctrl.onCaretMove(0, 22);
  expect(ctrl.scrollY()).toBe(0);

  // Simulating taller DirectWrite CJK line metrics (e.g. 34px/line -> 4th line already touches 132px bottom edge)
  ctrl.resetScroll();
  ctrl.onCaretMove(102, 34); // line 4: [102..136] > 132
  ctrl.onContentSizeChange(136, { caretAtEnd: true });
  expect(ctrl.scrollY()).toBe(4);
  expect(102 + 34).toBeLessThanOrEqual(ctrl.scrollY() + ctrl.viewportHeight());
  // Line 5: [136..170] -> scrolls to 38 so full line 5 is visible
  ctrl.onCaretMove(136, 34);
  ctrl.onContentSizeChange(170, { caretAtEnd: true });
  expect(ctrl.scrollY()).toBe(38);
  expect(136 + 34).toBeLessThanOrEqual(ctrl.scrollY() + ctrl.viewportHeight());

  // Large programmatic paste / draft restore reveals bottom immediately on contentSize update
  ctrl.resetScroll();
  ctrl.requestRevealBottom();
  ctrl.onContentSizeChange(242, { caretAtEnd: true });
  expect(ctrl.scrollY()).toBe(110);

  // Reset returns to clean 44pt / scrollY = 0
  ctrl.resetScroll();
  expect(ctrl.viewportHeight()).toBe(44);
  expect(ctrl.scrollY()).toBe(0);
  expect(scrollCalls.at(-1)).toBe(0);
});

test("Chat composer grows smoothly across 1–6+ lines, handles CJK/English soft wrap & Shift+Enter, and resets on clear", async () => {
  const app = await open("../../App.demo.tsx", { width: 1440, height: 900, platform: "windows" });

  // Initial empty state: viewport minHeight = 2 * lh(22) = 44pt, inner Input holds +1 line native buffer (66pt)
  const h0 = app.layout("id:chat-composer-scroll");
  expect(h0).not.toBeNull();
  expect(h0!.height).toBe(44);
  expect(app.layout("id:chat-composer-input")!.height).toBe(66);

  // 1 line stays at minHeight (44pt)
  await app.type("id:chat-composer-input", "第一行 Hello ANNA");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(44);

  // 2 lines (Shift+Enter / hard newline) fits cleanly inside 44pt without overflow
  await app.type("id:chat-composer-input", "\n第二行 mixed 中文 and English");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(44);

  // 3 and 4 lines grow monotonically by exact lineHeight (22pt per line), inner Input keeps 1-line buffer
  await app.type("id:chat-composer-input", "\n第三行");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(66);
  expect(app.layout("id:chat-composer-input")!.height).toBe(88);

  await app.type("id:chat-composer-input", "\n第四行");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(88);
  expect(app.layout("id:chat-composer-input")!.height).toBe(110);

  // Exceeding 6 lines clamps outer Scroll cleanly at maxHeight = 6 * lh(22) = 132pt while inner Input grows untruncated
  await app.type("id:chat-composer-input", "\n第五行\n第六行\n第七行\n第八行");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(132);
  expect(app.layout("id:chat-composer-input")!.height).toBe(198);

  // Clearing text restores initial minHeight cleanly
  await app.clear("id:chat-composer-input");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(44);
  expect(app.layout("id:chat-composer-input")!.height).toBe(66);

  // Long CJK/English soft-wrapped line (no explicit \n) grows beyond initial 44pt and stays bounded at 132pt
  await app.type(
    "id:chat-composer-input",
    "这是一段非常长的中英文混合 soft wrap 自动软换行测试文本用于验证没有显式换行符时输入框也能自动增高并且从第一行完整显示到最后一行 ".repeat(
      5,
    ),
  );
  const hSoftWrap = app.layout("id:chat-composer-scroll")!;
  expect(hSoftWrap.height).toBeGreaterThan(44);
  expect(hSoftWrap.height).toBeLessThanOrEqual(132);
  expect(app.layout("id:chat-composer-input")!.height).toBeGreaterThan(hSoftWrap.height);

  // Clearing soft-wrapped text restores minHeight
  await app.clear("id:chat-composer-input");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(44);
});

test("Multiline Composer (>6 lines) stays stable across continued typing, image paste, plain-text paste, and consecutive sends", async () => {
  const app = await open("../../App.demo.tsx", { width: 1440, height: 900, platform: "windows" });

  // Type 8 lines so multiline composer reaches its 6-line viewport maxHeight (132pt) and scrolls outer Scroll
  const eightLines = [
    "第1行：测试长文本",
    "第2行：继续输入",
    "第3行：保持滚动位置",
    "第4行：原生不重置",
    "第5行：超过六行测试",
    "第6行：到达最大高度",
    "第7行：滚动条出现",
    "第8行：当前正在输入底部行",
  ].join("\n");
  await app.type("id:chat-composer-input", eightLines);
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(132);
  expect(app.layout("id:chat-composer-input")!.height).toBe(198);
  expect(app.value("id:chat-composer-input")).toBe(eightLines);

  // Paste an image attachment path while at >6 lines: chip mounts without clobbering text or height
  await app.paste("id:chat-composer-input", {
    text: "C:\\workspace\\project\\apps\\desktop\\src\\assets\\anna-icon.png",
  });
  expect(app.layout("id:composer-attachments-bar")).not.toBeNull();
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(132);
  expect(app.value("id:chat-composer-input")).toBe(eightLines);

  // Continue typing on line 9 and paste plain text via native `insertText`
  await app.type("id:chat-composer-input", "\n第9行：贴图后继续打字 ");
  await app.paste("id:chat-composer-input", {
    text: "plain-tail",
    html: "<b>plain-tail</b>",
  });
  expect(app.value("id:chat-composer-input")).toBe(`${eightLines}\n第9行：贴图后继续打字 plain-tail`);
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(132);
  expect(app.layout("id:chat-composer-input")!.height).toBe(220);

  // Consecutive sends must both clear native Input cleanly and restore minHeight (44pt)
  await app.press("id:chat-send-btn");
  expect(app.value("id:chat-composer-input")).toBe("");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(44);
  expect(app.layout("id:composer-attachments-bar")).toBeNull();

  await app.type("id:chat-composer-input", "第二条连续发送\n第2行\n第3行");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(66);
  await app.press("id:chat-send-btn");
  expect(app.value("id:chat-composer-input")).toBe("");
  expect(app.layout("id:chat-composer-scroll")!.height).toBe(44);
});
