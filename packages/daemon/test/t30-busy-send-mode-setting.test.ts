import { describe, expect, test } from "bun:test";
import type { FixtureTurnHandler } from "../src/harness/driver-factory.ts";
import { createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

describe("T30: defaultBusySendMode setting persistence & command-bus fallback", () => {
  test("T30.1: defaultBusySendMode defaults to queue, persists across settings.get & system.hello", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const initial = await client.call("settings.get", {});
      expect(initial.settings.defaultBusySendMode).toBe("queue");

      const updated = await client.call("settings.update", { defaultBusySendMode: "steer" });
      expect(updated.settings.defaultBusySendMode).toBe("steer");

      const reloaded = await client.call("settings.get", {});
      expect(reloaded.settings.defaultBusySendMode).toBe("steer");

      const hello = await client.call("system.hello", {
        clientName: "t30",
        clientVersion: "1",
        lastSeqId: 0,
      });
      expect(hello.snapshot?.settings?.defaultBusySendMode).toBe("steer");

      const reverted = await client.call("settings.update", { defaultBusySendMode: "queue" });
      expect(reverted.settings.defaultBusySendMode).toBe("queue");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T30.2: busy chat.send without explicit deliveryMode follows settings.defaultBusySendMode", async () => {
    let firstAborted = false;
    let calls = 0;
    const handler: FixtureTurnHandler = async (req) => {
      calls += 1;
      const sid = req.externalSid ?? "sess-t30";
      req.onEvent({ type: "session_id", sessionId: sid });
      if (req.prompt.includes("[slow]")) {
        // Simulate pre-reply thinking phase (C-140: steerable until reply text delta starts streaming)
        req.onEvent({
          type: "trace",
          item: { id: "t30-think", ts: Date.now(), kind: "thought", title: "Working...", status: "running" },
        });
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) {
            firstAborted = true;
            resolve();
            return;
          }
          req.signal?.addEventListener(
            "abort",
            () => {
              firstAborted = true;
              resolve();
            },
            { once: true },
          );
        });
        return { text: "working...", externalSid: sid, costUsd: 0, exitCode: 0, aborted: true };
      }
      return { text: `done:${req.prompt}`, externalSid: sid, costUsd: 0, exitCode: 0, aborted: false };
    };

    const env = await createTestDaemon({ fixtureHandler: handler });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("settings.update", { defaultBusySendMode: "steer" });

      const first = await client.call("chat.send", { channel: "anna", text: "first [slow]" });
      expect(first.turnId).toBeTruthy();
      await waitUntil(() => calls === 1);

      // Omit deliveryMode -> must pick up settings.defaultBusySendMode ("steer") and abort the slow turn
      const second = await client.call("chat.send", { channel: "anna", text: "urgent steer" });
      expect(second.queued?.mode).toBe("steer");
      await waitUntil(() => firstAborted && calls >= 2);
      expect(firstAborted).toBe(true);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
