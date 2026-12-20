import { describe, expect, test } from "bun:test";
import {
  buildAnnaGlobalSystemPrompt,
  buildCaptainSystemPrompt,
  buildSubAgentSystemPrompt,
  buildUserAddressingDirective,
  userReference,
} from "../src/harness/prompt-builder.ts";
import { normalizeUserName, USER_NAME_MAX_LENGTH } from "../src/db/repos/settings.repo.ts";
import type { ProjectRecord } from "../src/db/repos/project.repo.ts";
import type { SubAgentDTO } from "@anna/shared";
import { createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

/** Lines that explicitly prohibit honorifics are the only place「老板」/"boss" may appear (as a ban). */
function isProhibitionLine(line: string): boolean {
  return line.includes("禁止") || line.startsWith("- Never use");
}

function addressingLines(prompt: string): string {
  return prompt
    .split("\n")
    .filter((l) => !isProhibitionLine(l))
    .join("\n");
}

describe("T18: User display name (userName) settings + agent addressing directive", () => {
  test("T18.1: normalizeUserName trims, caps at 40 code points, empty → unset", () => {
    expect(normalizeUserName("  小林  ")).toBe("小林");
    expect(normalizeUserName("")).toBeUndefined();
    expect(normalizeUserName("   \n\t ")).toBeUndefined();
    expect(normalizeUserName(undefined)).toBeUndefined();
    expect(normalizeUserName("Ada\nLovelace")).toBe("Ada Lovelace");
    const long = "名".repeat(60);
    expect(Array.from(normalizeUserName(long)!).length).toBe(USER_NAME_MAX_LENGTH);
    expect(USER_NAME_MAX_LENGTH).toBe(40);
  });

  test("T18.2: buildUserAddressingDirective — set vs unset, never instructs「老板」", () => {
    const named = buildUserAddressingDirective("  Alex  ");
    expect(named).toContain("## 用户称呼 (User Addressing)");
    expect(named).toContain("对方的名字是「Alex」");
    expect(named).toContain("默认不要在回复开头喊对方名字，直接切入正题");
    expect(named).toContain("仅在首次打招呼或郑重提醒时，偶尔自然提及「Alex」");
    expect(named).toContain('The user\'s name is "Alex"');
    expect(named).toContain('By default, do NOT start replies with "Alex" — jump straight to the point');
    expect(named).toContain("平等");
    expect(named).toContain("collaborative");
    expect(named).not.toContain("「你」");
    // Explicit prohibition of honorifics / sycophantic / paternalistic address
    expect(named).toMatch(/禁止使用「老板」/);
    expect(named).toContain("sycophantic");
    expect(named).toContain("paternalistic");
    // Outside the ban line,「老板」/boss never appears
    expect(addressingLines(named)).not.toContain("老板");
    expect(addressingLines(named).toLowerCase()).not.toContain("boss");

    for (const unset of [undefined, null, "", "   "]) {
      const neutral = buildUserAddressingDirective(unset);
      expect(neutral).toContain("中性的「你」");
      expect(neutral).toContain('neutrally as "you"');
      expect(neutral).toMatch(/禁止使用「老板」/);
      expect(addressingLines(neutral)).not.toContain("老板");
      expect(addressingLines(neutral).toLowerCase()).not.toContain("boss");
    }

    expect(userReference("Alex")).toBe("Alex");
    expect(userReference(undefined)).toBe("用户");
    expect(userReference("  ")).toBe("用户");
  });

  test("T18.3: all three prompt tiers inject the directive and contain no hardcoded「老板」", () => {
    const project = {
      id: "p1",
      name: "Demo",
      rootPath: "C:/demo",
      memoryVersion: 1,
    } as unknown as ProjectRecord;
    const subAgent = {
      code: "WORKER-1",
      branch: "anna/w1",
      portOffset: 0,
      allowedPaths: ["**"],
      taskSpecMd: "do it",
      taskTitle: "t",
    } as unknown as SubAgentDTO;

    for (const userName of ["小林", undefined]) {
      const prompts = [
        buildAnnaGlobalSystemPrompt({ globalMemory: [], projectsSummary: [], userName }),
        buildCaptainSystemPrompt({ project, globalMemory: [], projectMemory: [], subAgents: [], userName }),
        buildSubAgentSystemPrompt({
          project,
          subAgent,
          globalMemory: [],
          projectMemory: [],
          upstreamHandoffs: [],
          userName,
        }),
      ];
      for (const p of prompts) {
        expect(p).toContain("## 用户称呼 (User Addressing)");
        expect(p).toContain(userName ? "默认不要在回复开头喊对方名字，直接切入正题" : "中性的「你」");
        expect(p).toContain(userName ? "偶尔自然提及「小林」" : "中性的「你」");
        expect(addressingLines(p)).not.toContain("老板");
      }
    }
  });

  test("T18.4: settings.update persists userName in settings_ext_json (trim, cap, clear) and agents receive it at turn time", async () => {
    const systemPrompts: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        systemPrompts.push(req.systemPrompt ?? "");
        return {
          text: "OK",
          externalSid: "sid-user-name",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // Default: unset
      const initial = await client.call("settings.get", {});
      expect(initial.settings.userName).toBeUndefined();

      // Set (trimmed) + persisted in settings_ext_json
      const set = await client.call("settings.update", { userName: "  小林  " });
      expect(set.settings.userName).toBe("小林");
      const fetched = await client.call("settings.get", {});
      expect(fetched.settings.userName).toBe("小林");
      const row = env.daemon.sqlite.db
        .query("SELECT settings_ext_json FROM system_state WHERE id = 'singleton'")
        .get() as { settings_ext_json: string };
      expect(JSON.parse(row.settings_ext_json).userName).toBe("小林");
      expect(env.daemon.repos.settings.getUserName()).toBe("小林");

      // Unrelated update keeps the name
      const other = await client.call("settings.update", { antigravityUsageQuotaEnabled: false });
      expect(other.settings.userName).toBe("小林");
      expect(other.settings.antigravityUsageQuotaEnabled).toBe(false);

      // ANNA turn reads the current name at turn time
      await client.call("chat.send", { channel: "anna", text: "hi" });
      await waitUntil(() => systemPrompts.length >= 1);
      expect(systemPrompts[0]).toContain("默认不要在回复开头喊对方名字，直接切入正题");
      expect(systemPrompts[0]).toContain("偶尔自然提及「小林」");
      expect(addressingLines(systemPrompts[0]!)).not.toContain("老板");

      // Length cap
      const long = await client.call("settings.update", { userName: "A".repeat(80) });
      expect(long.settings.userName).toBe("A".repeat(40));

      // Empty string → unset (key removed from ext json)
      const cleared = await client.call("settings.update", { userName: "   " });
      expect(cleared.settings.userName).toBeUndefined();
      const row2 = env.daemon.sqlite.db
        .query("SELECT settings_ext_json FROM system_state WHERE id = 'singleton'")
        .get() as { settings_ext_json: string };
      expect("userName" in JSON.parse(row2.settings_ext_json)).toBe(false);
      expect(env.daemon.repos.settings.getUserName()).toBeUndefined();

      // Next ANNA turn falls back to neutral「你」
      await client.call("chat.send", { channel: "anna", text: "hi again" });
      await waitUntil(() => systemPrompts.length >= 2);
      expect(systemPrompts[1]).toContain("中性的「你」");
      expect(systemPrompts[1]).not.toContain("小林");

      // Over-long raw input is rejected by the zod schema
      await expect(client.call("settings.update", { userName: "x".repeat(500) })).rejects.toThrow();

      await client.close();
    } finally {
      await env.cleanup();
    }
  });
});
