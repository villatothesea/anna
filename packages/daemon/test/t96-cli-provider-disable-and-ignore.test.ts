import { describe, expect, test } from "bun:test";
import {
  isCliUpdateActionable,
  isCliUpdateVersionIgnored,
  mergeIgnoredCliUpdateVersions,
  normalizeCliVersionToken,
  normalizeIgnoredCliUpdateVersions,
} from "@anna/shared";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

describe("T96: CLI providerConfigs persistence & ignoredCliUpdateVersions policy", () => {
  test("T96.1: shared cli-update-policy pure helpers enforce disabled gating, ignore matching, and newer-version recovery", () => {
    expect(normalizeCliVersionToken("  v1.2.3  ")).toBe("1.2.3");
    expect(normalizeCliVersionToken("V2.0.0-rc1")).toBe("2.0.0-rc1");
    expect(normalizeCliVersionToken("   ")).toBeNull();

    expect(
      normalizeIgnoredCliUpdateVersions({
        claude: "v1.0.25",
        codex: " 0.11.0 ",
        unknown: "9.9.9",
        opencode: "",
      }),
    ).toEqual({
      claude: "1.0.25",
      codex: "0.11.0",
    });

    const merged = mergeIgnoredCliUpdateVersions(
      { claude: "1.0.25", codex: "0.11.0" },
      { claude: null, antigravity: "v2.4.0" },
    );
    expect(merged).toEqual({
      codex: "0.11.0",
      antigravity: "2.4.0",
    });

    // Version matching strips leading v and automatically stops matching when a newer version arrives
    expect(isCliUpdateVersionIgnored("claude", "v1.0.25", { claude: "1.0.25" })).toBe(true);
    expect(isCliUpdateVersionIgnored("claude", "1.0.26", { claude: "1.0.25" })).toBe(false);

    const claudeUpdate = {
      cli: "claude" as const,
      latestVersion: "1.0.25",
      updateAvailable: true,
      status: "idle" as const,
    };

    // Disabled provider NEVER triggers actionable update
    expect(isCliUpdateActionable(claudeUpdate, false, {})).toBe(false);
    // Enabled & unignored triggers actionable update
    expect(isCliUpdateActionable(claudeUpdate, true, {})).toBe(true);
    // Enabled & ignored version suppresses actionable update
    expect(isCliUpdateActionable(claudeUpdate, true, { claude: "1.0.25" })).toBe(false);
    // Newer upstream version automatically restores actionable update
    expect(
      isCliUpdateActionable({ ...claudeUpdate, latestVersion: "1.0.26" }, true, { claude: "1.0.25" }),
    ).toBe(true);
    // Updated status never triggers
    expect(
      isCliUpdateActionable({ ...claudeUpdate, status: "updated" }, true, {}),
    ).toBe(false);
  });

  test("T96.2: daemon persists providerConfigs.enabled=false and ignoredCliUpdateVersions across settings.get and system.hello", async () => {
    const env = await createTestDaemon();
    const ws = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // 1. Disable claude and set custom extraArgs via cli.setDefault(scope='provider')
      const setRes = await ws.call("cli.setDefault", {
        scope: "provider",
        cli: "claude",
        patch: {
          enabled: false,
          extraArgs: "--verbose",
          defaultThinking: "medium",
          defaultContext: "200k",
          defaultFast: true,
        },
      });
      expect(setRes.updated).toBe(true);

      // 2. Ignore a CLI update version via settings.update
      const upd1 = await ws.call("settings.update", {
        ignoredCliUpdateVersions: { claude: "v1.0.25", codex: "0.11.0" },
      });
      expect(upd1.settings.ignoredCliUpdateVersions).toEqual({
        claude: "1.0.25",
        codex: "0.11.0",
      });

      // 3. system.hello returns both providerConfigs and ignoredCliUpdateVersions
      const hello = await ws.call("system.hello", { lastSeqId: 0 });

      expect(hello.snapshot?.settings?.providerConfigs?.claude).toMatchObject({
        enabled: false,
        extraArgs: "--verbose",
        defaultThinking: "medium",
        defaultContext: "200k",
        defaultFast: true,
      });
      expect(hello.snapshot?.settings?.ignoredCliUpdateVersions).toEqual({
        claude: "1.0.25",
        codex: "0.11.0",
      });

      // 4. Clearing a single CLI ignored version with null leaves others intact
      const upd2 = await ws.call("settings.update", {
        ignoredCliUpdateVersions: { claude: null },
      });
      expect(upd2.settings.ignoredCliUpdateVersions).toEqual({
        codex: "0.11.0",
      });

      const getRes = await ws.call("settings.get", {});
      expect(getRes.settings.ignoredCliUpdateVersions).toEqual({
        codex: "0.11.0",
      });
    } finally {
      ws.close();
      await env.cleanup();
    }
  });
});
