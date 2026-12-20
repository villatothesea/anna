import { describe, expect, test } from "bun:test";
import { normalizeChatRailPosition } from "@anna/shared";
import { createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

describe("T100: chatRailPosition settings persistence & backward compatibility", () => {
  test("T100.1: normalizeChatRailPosition defaults invalid/absent values to right", () => {
    expect(normalizeChatRailPosition(undefined)).toBe("right");
    expect(normalizeChatRailPosition(null)).toBe("right");
    expect(normalizeChatRailPosition("")).toBe("right");
    expect(normalizeChatRailPosition("center")).toBe("right");
    expect(normalizeChatRailPosition("right")).toBe("right");
    expect(normalizeChatRailPosition("left")).toBe("left");
  });

  test("T100.2: daemon defaults chatRailPosition to right, persists updates to SQLite, and broadcasts settings.updated", async () => {
    const ctx = await createTestDaemon();
    const ws = await TestWsClient.connect(ctx.wsUrl, ctx.token);
    try {
      const initial = await ws.call("settings.get", {});
      expect(initial.settings.chatRailPosition).toBe("right");

      const toLeft = await ws.call("settings.update", { chatRailPosition: "left" });
      expect(toLeft.settings.chatRailPosition).toBe("left");
      expect(ctx.daemon.repos.settings.getFullSettings().chatRailPosition).toBe("left");

      await waitUntil(() =>
        ws.events.some(
          (e) =>
            e.type === "settings.updated" &&
            (e.payload as { settings?: { chatRailPosition?: string } }).settings?.chatRailPosition ===
              "left",
        ),
      );

      // Unrelated settings.update preserves chatRailPosition
      const other = await ws.call("settings.update", { showProcessInChat: true });
      expect(other.settings.chatRailPosition).toBe("left");
      expect(ctx.daemon.repos.settings.getFullSettings().chatRailPosition).toBe("left");

      // Switch back to right
      const toRight = await ws.call("settings.update", { chatRailPosition: "right" });
      expect(toRight.settings.chatRailPosition).toBe("right");
      expect(ctx.daemon.repos.settings.getFullSettings().chatRailPosition).toBe("right");

      // Invalid value is rejected by Zod schema
      let rejected = false;
      try {
        await ws.call("settings.update", { chatRailPosition: "top" as "left" });
      } catch {
        rejected = true;
      }
      expect(rejected).toBe(true);
    } finally {
      ws.close();
      await ctx.cleanup();
    }
  });
});
