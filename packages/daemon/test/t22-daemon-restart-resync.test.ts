import { describe, expect, test } from "bun:test";
import { isPortHeldByAnnad } from "../src/index.ts";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

describe("T22: daemon restart resync + single-instance guard", () => {
  test("a port owned by another annad is detected (so a 2nd start backs off); others are not", async () => {
    const env = await createTestDaemon();
    const plain = Bun.serve({ port: 0, fetch: () => new Response("hello") });
    const unauth = Bun.serve({ port: 0, fetch: () => Response.json({ error: "nope" }, { status: 401 }) });
    try {
      const annadPort = Number(new URL(env.httpUrl).port);
      expect(await isPortHeldByAnnad(annadPort)).toBe(true);
      expect(await isPortHeldByAnnad(plain.port!)).toBe(false);
      expect(await isPortHeldByAnnad(unauth.port!)).toBe(false);
      // Nothing listening
      const free = Bun.serve({ port: 0, fetch: () => new Response("") });
      const freePort = free.port!;
      free.stop(true);
      expect(await isPortHeldByAnnad(freePort, 800)).toBe(false);
    } finally {
      plain.stop(true);
      unauth.stop(true);
      await env.cleanup();
    }
  });

  test("restarted daemon (new instanceId, persisted journal) answers a full snapshot; account changes are live events", async () => {
    const env = await createTestDaemon();
    try {
      // Stub every CLI auth probe BEFORE the first hello: no real CLI spawns (deterministic and fast
      // under full-suite load). The boot probe sees "signed out"; the explicit probe below signs in.
      let signedIn = false;
      env.daemon.cliAccountService.setCommandRunnerForTest({
        async runCommand() {
          return signedIn
            ? { exitCode: 0, stdout: "Signed in as dev@example.com (Google OAuth).", stderr: "" }
            : { exitCode: 1, stdout: "Not signed in.", stderr: "" };
        },
      });
      const c1 = await TestWsClient.connect(env.wsUrl, env.token);
      const h1 = await c1.call("system.hello", { clientName: "t22", clientVersion: "1", lastSeqId: 0 });
      expect(h1.syncMode).toBe("full_snapshot");

      // An account record changing (e.g. the boot probe filling in the agy email) is broadcast live.
      signedIn = true;
      type AccountsPayload = { driver?: string; accounts?: Array<{ accountEmail: string | null; isActive: boolean }> };
      const live = c1.waitForEvent((ev) => {
        if (ev.type !== "cli.accountUpdated") return false;
        const p = ev.payload as AccountsPayload;
        // (the boot probe during hello may already have broadcast the machine's real account first)
        return p.driver === "antigravity" && Boolean(p.accounts?.some((a) => a.isActive && a.accountEmail === "dev@example.com"));
      }, 20_000);
      await c1.call("cli.account.status", { cli: "antigravity" });
      const ev = await live;
      const accounts = (ev.payload as { accounts: Array<{ accountEmail: string | null; isActive: boolean }> })
        .accounts;
      expect(accounts.filter((a) => a.isActive).map((a) => a.accountEmail)).toEqual(["dev@example.com"]);
      const seq = ev.seqId;
      await c1.close();

      // Same boot → delta replay is fine
      const c2 = await TestWsClient.connect(env.wsUrl, env.token);
      const h2 = await c2.call("system.hello", {
        clientName: "t22",
        clientVersion: "1",
        lastSeqId: seq,
        lastInstanceId: h1.instanceId,
      });
      expect(h2.syncMode).toBe("delta_replay");
      await c2.close();

      // Client still remembers the previous boot (simulated restart: journal seq still valid) → full snapshot
      const c3 = await TestWsClient.connect(env.wsUrl, env.token);
      const h3 = await c3.call("system.hello", {
        clientName: "t22",
        clientVersion: "1",
        lastSeqId: seq,
        lastInstanceId: "a-previous-daemon-boot",
      });
      expect(h3.syncMode).toBe("full_snapshot");
      expect(h3.snapshot).toBeDefined();
      await c3.close();
    } finally {
      await env.cleanup();
    }
  }, 60_000);
});
