import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGY_USAGE_TIMEOUT_MS,
  CLAUDE_USAGE_TIMEOUT_MS,
  CliUsageService,
  isDegradedUsageResult,
  parseAgyUsageJson,
  parseClaudeUsageJson,
  sanitizeNestedClaudeEnv,
  scanClaudeLocalJsonlUsage,
} from "../src/cli-supply/usage-service.ts";
import type { CliSupplyRegistry } from "../src/cli-supply/registry.ts";
import type { SettingsRepo } from "../src/db/repos/settings.repo.ts";
import type { ProcessTreeRegistry } from "../src/harness/win32-job.ts";

// Real `agy -p /usage --output-format json` payload shape (captured 2026-12-11).
const AGY_DUAL_POOL = {
  conversation_id: "",
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t39%\t…",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.386251300573349, reset_time: "2026-12-12T23:07:30Z" },
            { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.9315279126167297, reset_time: "2026-12-11T04:20:58Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0, reset_time: "2026-12-15T14:43:25Z" },
            { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", disabled: true, remaining_fraction: 1 },
          ],
        },
      ],
    },
  },
};

describe("T17: CLI usage parsers (agy dual pools / claude /usage) & nested env hygiene", () => {
  test("agy dual pools: 5h before weekly per group, Gemini drives the summary, disabled bucket flagged", () => {
    const now = Date.parse("2026-12-11T03:31:00Z");
    const r = parseAgyUsageJson(JSON.stringify(AGY_DUAL_POOL), now)!;
    expect(r).not.toBeNull();
    expect(r.buckets.map((b) => b.id)).toEqual(["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"]);
    expect(r.fiveHourPct).toBe(7);
    expect(r.weeklyPct).toBe(61);
    const disabled = r.buckets.find((b) => b.id === "3p-5h")!;
    expect(disabled.disabled).toBe(true);
    expect(disabled.resetLabel).toBe("");
    const exhausted = r.buckets.find((b) => b.id === "3p-weekly")!;
    expect(exhausted.remainingPct).toBe(0);
    expect(exhausted.usedPct).toBe(100);
    expect(r.buckets.find((b) => b.id === "gemini-5h")!.resetLabel).toBe("50m");
  });

  test("agy: non-Gemini-only accounts fall back to first enabled bucket; empty/garbage returns null", () => {
    const only3p = {
      command: { data: { groups: [AGY_DUAL_POOL.command.data.groups[1]] } },
    };
    const r = parseAgyUsageJson(JSON.stringify(only3p))!;
    expect(r.fiveHourPct).toBeNull(); // the only 5h bucket is disabled
    expect(r.weeklyPct).toBe(100);
    expect(parseAgyUsageJson("")).toBeNull();
    expect(parseAgyUsageJson("not json")).toBeNull();
    expect(parseAgyUsageJson(JSON.stringify({ status: "ERROR", error: "not logged in" }))).toBeNull();
  });

  test("claude /usage: session / week(all) / week(model) lines", () => {
    const stdout = JSON.stringify({
      is_error: false,
      total_cost_usd: 0,
      result:
        "You are currently using your subscription to power your Claude Code usage\n\nCurrent session: 8% used · resets Dec 11, 12:39pm (Asia/Taipei)\nCurrent week (all models): 17% used · resets Dec 17, 8:59am (Asia/Taipei)\nCurrent week (Fable): 0% used · resets Dec 17, 9am (Asia/Taipei)\n\nLast 24h · 2071 requests · 10 sessions\n  75%  Start fresh when you switch tasks",
    });
    const r = parseClaudeUsageJson(stdout)!;
    expect(r.source).toBe("claude_cli_usage");
    expect(r.buckets.map((b) => b.id)).toEqual(["claude-session-5h", "claude-weekly-all", "claude-weekly-fable"]);
    expect(r.fiveHourPct).toBe(8);
    expect(r.weeklyPct).toBe(17);
    expect(r.fiveHourReset).toBe("Dec 11, 12:39pm");
    expect(parseClaudeUsageJson(JSON.stringify({ is_error: true, result: "Current session: 1% used" }))).toBeNull();
    expect(parseClaudeUsageJson(JSON.stringify({ result: "Please run /login" }))).toBeNull();
  });

  test("claude /usage: handles elapsed-window segments (1h 15m of 5h / day 3 of 7) and never borrows sub-model 0% as 100%", () => {
    const stdout = JSON.stringify({
      is_error: false,
      total_cost_usd: 0,
      result:
        "You are currently using your subscription to power your Claude Code usage\n\nCurrent session: 3% used · 1h 15m of 5h · resets Dec 13, 12am (Asia/Taipei)\nCurrent week (all models): 33% used · day 3 of 7 · resets Dec 17, 9am (Asia/Taipei)\nCurrent week (Fable): 0% used · resets Dec 17, 9am (Asia/Taipei)\n",
    });
    const r = parseClaudeUsageJson(stdout)!;
    expect(r).not.toBeNull();
    expect(r.source).toBe("claude_cli_usage");
    expect(r.buckets.map((b) => [b.id, b.usedPct, b.remainingPct, b.resetLabel])).toEqual([
      ["claude-session-5h", 3, 97, "Dec 13, 12am"],
      ["claude-weekly-all", 33, 67, "Dec 17, 9am"],
      ["claude-weekly-fable", 0, 100, "Dec 17, 9am"],
    ]);
    expect(r.fiveHourPct).toBe(3);
    expect(r.weeklyPct).toBe(33);
    expect(r.fiveHourReset).toBe("Dec 13, 12am");
    expect(r.weeklyReset).toBe("Dec 17, 9am");

    // Edge case: if only a sub-model line (0% used) is present, 5h & weekly summaries MUST be null (not fabricated 100%!)
    const onlySubModel = parseClaudeUsageJson(
      JSON.stringify({
        is_error: false,
        result: "Current week (Fable): 0% used · resets Dec 17, 9am (Asia/Taipei)",
      }),
    )!;
    expect(onlySubModel).not.toBeNull();
    expect(onlySubModel.fiveHourPct).toBeNull();
    expect(onlySubModel.weeklyPct).toBeNull();
    expect(onlySubModel.buckets).toHaveLength(1);
  });

  test("scanClaudeLocalJsonlUsage never fabricates 100% remaining percentages when /usage is unavailable", () => {
    const emptyHome = mkdtempSync(join(tmpdir(), "anna-cc-usage-empty-"));
    try {
      const r = scanClaudeLocalJsonlUsage(emptyHome, Date.now());
      expect(r.source).toBe("claude_local_jsonl");
      expect(r.fiveHourPct).toBeNull();
      expect(r.weeklyPct).toBeNull();
      expect(r.buckets).toEqual([]);
    } finally {
      rmSync(emptyHome, { recursive: true, force: true });
    }
  });

  test("CliUsageService.getUsage: force=false hits TTL cache, force=true penetrates cache and returns fresh quota", async () => {
    let calls = 0;
    const svc = new CliUsageService({
      cliRegistry: {
        list: async () => [
          {
            id: "claude",
            installed: true,
            executablePath: "claude",
          },
        ],
      } as unknown as CliSupplyRegistry,
      settingsRepo: {
        getFullSettings: () => ({ antigravityUsageQuotaEnabled: false }),
      } as unknown as SettingsRepo,
      processRegistry: {
        attach: () => {},
        kill: async () => {},
      } as unknown as ProcessTreeRegistry,
      probeRunner: async () => {
        calls++;
        const used = calls === 1 ? 10 : 42;
        return {
          stdout: JSON.stringify({
            is_error: false,
            result: `Current session: ${used}% used · 1h of 5h · resets Dec 13, 12am (Asia/Taipei)\nCurrent week (all models): ${used + 5}% used · day 3 of 7 · resets Dec 17, 9am (Asia/Taipei)`,
          }),
          stderr: "",
          exitCode: 0,
          timedOut: false,
        };
      },
    });

    const first = await svc.getUsage({ driver: "claude", force: false });
    expect(calls).toBe(1);
    expect(first.usage.claude?.cached).toBe(false);
    expect(first.usage.claude?.fiveHourPct).toBe(10);

    const secondCached = await svc.getUsage({ driver: "claude", force: false });
    expect(calls).toBe(1);
    expect(secondCached.usage.claude?.cached).toBe(true);
    expect(secondCached.usage.claude?.fiveHourPct).toBe(10);

    const thirdForced = await svc.getUsage({ driver: "claude", force: true });
    expect(calls).toBe(2);
    expect(thirdForced.usage.claude?.cached).toBe(false);
    expect(thirdForced.usage.claude?.fiveHourPct).toBe(42);
    expect(thirdForced.usage.claude?.weeklyPct).toBe(47);
  });

  test("sanitizeNestedClaudeEnv strips nested-session markers but keeps auth & PATH", () => {
    const out = sanitizeNestedClaudeEnv({
      PATH: "C:/bin",
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_CODE_SESSION_ID: "s",
      CLAUDE_CODE_MESSAGING_SOCKET: "x",
      CLAUDE_CODE_MESSAGING_TOKEN: "t",
      CLAUDE_PID: "1",
      CLAUDE_CODE_OAUTH_TOKEN: "keep",
      ANTHROPIC_BASE_URL: "keep",
      CLAUDE_CONFIG_DIR: "keep",
    });
    expect(Object.keys(out).sort()).toEqual(["ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "PATH"]);
  });

  test("CliUsageService: relaxed probe timeouts (agy 40s / claude 25s), warn logging on timeout, and no 5-min cache for claude_local_jsonl fallback", async () => {
    expect(AGY_USAGE_TIMEOUT_MS).toBe(40_000);
    expect(CLAUDE_USAGE_TIMEOUT_MS).toBe(25_000);

    const seenTimeouts: Record<string, number> = {};
    const warnMessages: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnMessages.push(args.map(String).join(" "));
    };

    let claudeCalls = 0;
    let agyCalls = 0;
    try {
      const svc = new CliUsageService({
        cliRegistry: {
          list: async () => [
            { id: "claude", installed: true, executablePath: "claude" },
            { id: "antigravity", installed: true, executablePath: "agy" },
          ],
        } as unknown as CliSupplyRegistry,
        settingsRepo: {
          getFullSettings: () => ({ antigravityUsageQuotaEnabled: true }),
        } as unknown as SettingsRepo,
        processRegistry: {
          attach: () => {},
          kill: async () => {},
        } as unknown as ProcessTreeRegistry,
        probeRunner: async (opts) => {
          const isAgy = opts.guardKey.includes("antigravity");
          seenTimeouts[isAgy ? "antigravity" : "claude"] = opts.timeoutMs;
          if (isAgy) {
            agyCalls++;
            return { stdout: "", stderr: "", exitCode: 1, timedOut: true };
          }
          claudeCalls++;
          if (claudeCalls === 1) {
            // Transient timeout on first call -> degrades to claude_local_jsonl
            return { stdout: "", stderr: "", exitCode: 1, timedOut: true };
          }
          return {
            stdout: JSON.stringify({
              is_error: false,
              result:
                "Current session: 14% used · resets Dec 15, 12pm (Asia/Taipei)\nCurrent week (all models): 29% used · resets Dec 19, 9am (Asia/Taipei)",
            }),
            stderr: "",
            exitCode: 0,
            timedOut: false,
          };
        },
      });

      // 1) Antigravity timeout uses 40s limit and logs a warn message
      const agyRes = await svc.getUsage({ driver: "antigravity", force: false });
      expect(seenTimeouts.antigravity).toBe(40_000);
      expect(agyCalls).toBe(1);
      expect(agyRes.usage.antigravity?.available).toBe(false);
      expect(agyRes.usage.antigravity?.error).toContain("40s");
      expect(warnMessages.some((m) => m.includes("antigravity") && m.includes("timed out"))).toBe(true);

      // 2) Claude timeout uses 25s limit, logs warn, returns degraded claude_local_jsonl, and is NOT cached for 5 min
      const claudeFirst = await svc.getUsage({ driver: "claude", force: false });
      expect(seenTimeouts.claude).toBe(25_000);
      expect(claudeCalls).toBe(1);
      expect(claudeFirst.usage.claude?.source).toBe("claude_local_jsonl");
      expect(isDegradedUsageResult(claudeFirst.usage.claude!)).toBe(true);
      expect(warnMessages.some((m) => m.includes("claude") && m.includes("timed out"))).toBe(true);

      // 3) Next force=false call immediately re-probes instead of serving stale degraded cache
      const claudeSecond = await svc.getUsage({ driver: "claude", force: false });
      expect(claudeCalls).toBe(2);
      expect(claudeSecond.usage.claude?.source).toBe("claude_cli_usage");
      expect(claudeSecond.usage.claude?.cached).toBe(false);
      expect(claudeSecond.usage.claude?.fiveHourPct).toBe(14);
      expect(claudeSecond.usage.claude?.weeklyPct).toBe(29);

      // 4) Subsequent concrete result IS cached normally
      const claudeThird = await svc.getUsage({ driver: "claude", force: false });
      expect(claudeCalls).toBe(2);
      expect(claudeThird.usage.claude?.cached).toBe(true);
    } finally {
      console.warn = origWarn;
    }
  });

  test("C-286: CliUsageService caches non-timeout degraded/expired claude /usage results with backoff (bypassed only by force=true)", async () => {
    let claudeCalls = 0;
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const svc = new CliUsageService({
        cliRegistry: {
          list: async () => [{ id: "claude", installed: true, executablePath: "claude" }],
        } as unknown as CliSupplyRegistry,
        settingsRepo: {
          getFullSettings: () => ({ antigravityUsageQuotaEnabled: false }),
        } as unknown as SettingsRepo,
        processRegistry: {
          attach: () => {},
          untrack: () => {},
          kill: async () => {},
        } as unknown as ProcessTreeRegistry,
        probeRunner: async () => {
          claudeCalls++;
          // Simulate expired subscription / unparseable output (not a timeout)
          return {
            stdout: JSON.stringify({ is_error: true, result: "Subscription expired" }),
            stderr: "",
            exitCode: 0,
            timedOut: false,
          };
        },
      });

      const first = await svc.getUsage({ driver: "claude", force: false });
      expect(claudeCalls).toBe(1);
      expect(first.usage.claude?.source).toBe("claude_local_jsonl");
      expect(first.usage.claude?.cached).toBe(false);

      // Immediate repeat force=false serves cached backoff fallback without spawning claude again
      const second = await svc.getUsage({ driver: "claude", force: false });
      expect(claudeCalls).toBe(1);
      expect(second.usage.claude?.source).toBe("claude_local_jsonl");
      expect(second.usage.claude?.cached).toBe(true);

      // Explicit force=true bypasses backoff cache for manual user refresh
      const forced = await svc.getUsage({ driver: "claude", force: true });
      expect(claudeCalls).toBe(2);
      expect(forced.usage.claude?.cached).toBe(false);
    } finally {
      console.warn = origWarn;
    }
  });
});
