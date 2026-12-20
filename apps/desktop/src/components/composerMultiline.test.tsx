import { expect, open, test } from "nsh/test";

test("Chat composer grows smoothly across 1–6+ lines, handles CJK/English soft wrap & Shift+Enter, and resets on clear", async () => {
  const app = await open("../../App.demo.tsx", { width: 1440, height: 900, platform: "windows" });

  // Initial empty state: minHeight = 2 * lh(22) = 44pt (exact 2 lines so typing line 2 never overflows initial height)
  const h0 = app.layout("id:chat-composer-input");
  expect(h0).not.toBeNull();
  expect(h0!.height).toBe(44);

  // 1 line stays at minHeight (44pt)
  await app.type("id:chat-composer-input", "第一行 Hello ANNA");
  const h1 = app.layout("id:chat-composer-input")!;
  expect(h1.height).toBe(44);

  // 2 lines (Shift+Enter / hard newline) fits cleanly inside 44pt without overflow
  await app.type("id:chat-composer-input", "\n第二行 mixed 中文 and English");
  const h2 = app.layout("id:chat-composer-input")!;
  expect(h2.height).toBe(44);

  // 3 and 4 lines grow monotonically by exact lineHeight (22pt per line)
  await app.type("id:chat-composer-input", "\n第三行");
  const h3 = app.layout("id:chat-composer-input")!;
  expect(h3.height).toBe(66);

  await app.type("id:chat-composer-input", "\n第四行");
  const h4 = app.layout("id:chat-composer-input")!;
  expect(h4.height).toBe(88);

  // Exceeding 6 lines clamps cleanly at maxHeight = 6 * lh(22) = 132pt
  await app.type("id:chat-composer-input", "\n第五行\n第六行\n第七行\n第八行");
  const h8 = app.layout("id:chat-composer-input")!;
  expect(h8.height).toBe(132);

  // Clearing text restores initial minHeight cleanly
  await app.clear("id:chat-composer-input");
  const hCleared = app.layout("id:chat-composer-input")!;
  expect(hCleared.height).toBe(44);

  // Long CJK/English soft-wrapped line (no explicit \n) grows beyond initial 44pt
  await app.type(
    "id:chat-composer-input",
    "这是一段非常长的中英文混合 soft wrap 自动软换行测试文本用于验证没有显式换行符时输入框也能自动增高并且从第一行完整显示到最后一行 ".repeat(
      5,
    ),
  );
  const hSoftWrap = app.layout("id:chat-composer-input")!;
  expect(hSoftWrap.height).toBeGreaterThan(44);
  expect(hSoftWrap.height).toBeLessThanOrEqual(132);

  // Clearing soft-wrapped text restores minHeight
  await app.clear("id:chat-composer-input");
  expect(app.layout("id:chat-composer-input")!.height).toBe(44);
});
