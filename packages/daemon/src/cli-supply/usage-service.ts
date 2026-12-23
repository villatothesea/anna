/**
 * Safe & Compliant Local CLI Usage / Quota Service
 *
 * - Antigravity (`agy`):
 *   Gated by `settings.antigravityUsageQuotaEnabled` (fail-closed when disabled!).
 *   Executes ONLY the official unmodified CLI headless command:
 *     `agy -p "/usage" --output-format json`
 *   with 5-minute TTL cache, 40s timeout, and Win32 JobObject kill protection.
 *   NEVER reads or extracts OAuth tokens.
 *
 * - Claude Code (`claude`):
 *   Purely offline local JSONL log aggregation over `~/.claude-cli/projects` and `~/.claude/projects`.
 *   Zero remote requests.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { CliDriverId, CliUsageBucketDTO, CliUsageResultDTO } from "@anna/shared";
import type { SettingsRepo } from "../db/repos/settings.repo.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";
import { type CliSupplyRegistry, resolveWindowsCliExecutable } from "./registry.ts";

export const USAGE_CACHE_TTL_MS = 5 * 60_000;
/** Backoff cache TTL for degraded/failed usage probes (e.g. expired Claude subscription / parse failure). */
export const USAGE_DEGRADED_CACHE_TTL_MS = 5 * 60_000;
export const USAGE_DEGRADED_MAX_BACKOFF_MS = 30 * 60_000;
export const AGY_USAGE_TIMEOUT_MS = 40_000;
export const CLAUDE_USAGE_TIMEOUT_MS = 25_000;
const FIVE_HOURS_MS = 5 * 60 * 60_000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60_000;

/**
 * Returns true when a usage result is a degraded fallback shell (e.g. `claude_local_jsonl`
 * with no quota percentages or buckets). Degraded results are intentionally NOT cached for
 * the full 5-minute TTL so a transient probe timeout can recover on the next refresh/retry.
 */
export function isDegradedUsageResult(result: CliUsageResultDTO): boolean {
  return (
    result.source === "claude_local_jsonl" &&
    result.fiveHourPct === null &&
    result.weeklyPct === null &&
    (!result.buckets || result.buckets.length === 0)
  );
}

interface AgyUsageBucketRaw {
  id?: string;
  name?: string;
  description?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
  disabled?: boolean;
}

interface AgyUsageGroupRaw {
  name?: string;
  description?: string;
  buckets?: AgyUsageBucketRaw[];
}

interface AgyUsagePayloadRaw {
  status?: string;
  response?: string;
  command?: {
    name?: string;
    data?: {
      description?: string;
      groups?: AgyUsageGroupRaw[];
    };
  };
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M tokens`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k tokens`;
  return `${n} tokens`;
}

function formatResetCountdown(resetIso: string | null | undefined, nowMs = Date.now()): string {
  if (!resetIso) return "—";
  const target = Date.parse(resetIso);
  if (!Number.isFinite(target)) return resetIso;
  const diffMs = target - nowMs;
  if (diffMs <= 0) return "即将重置";
  const totalMins = Math.round(diffMs / 60_000);
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

/**
 * Pure parser for `agy -p "/usage" --output-format json` stdout.
 * Exported for unit testing.
 */
export function parseAgyUsageJson(
  stdout: string,
  nowMs = Date.now(),
): CliUsageResultDTO | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;

  let parsed: AgyUsagePayloadRaw | null = null;
  try {
    parsed = JSON.parse(trimmed) as AgyUsagePayloadRaw;
  } catch {
    // Handle possible non-JSON prefix lines before the JSON object
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as AgyUsagePayloadRaw;
      } catch {
        return null;
      }
    }
  }
  if (!parsed) return null;

  const groups = parsed.command?.data?.groups;
  const buckets: CliUsageBucketDTO[] = [];

  if (Array.isArray(groups)) {
    for (const grp of groups) {
      const groupName = typeof grp.name === "string" && grp.name.trim() ? grp.name.trim() : "Models";
      if (!Array.isArray(grp.buckets)) continue;
      const sortedBuckets = [...grp.buckets].sort((a, b) => {
        const rank = (w?: string) => (w === "5h" ? 0 : w === "weekly" ? 1 : 2);
        return rank(a.window) - rank(b.window);
      });
      for (const b of sortedBuckets) {
        const frac =
          typeof b.remaining_fraction === "number" && Number.isFinite(b.remaining_fraction)
            ? Math.max(0, Math.min(1, b.remaining_fraction))
            : 1;
        const remainingPct = Math.round(frac * 100);
        const usedPct = Math.max(0, Math.min(100, 100 - remainingPct));
        const win: "5h" | "weekly" | "other" =
          b.window === "5h" ? "5h" : b.window === "weekly" ? "weekly" : "other";
        const resetTime = typeof b.reset_time === "string" && b.reset_time ? b.reset_time : null;
        const resetLabel = b.disabled ? "" : formatResetCountdown(resetTime, nowMs);
        const winLabel =
          win === "5h"
            ? "5h 限额"
            : win === "weekly"
              ? "每周限额"
              : typeof b.name === "string" && b.name
                ? b.name
                : `${groupName} (${win})`;
        buckets.push({
          id: typeof b.id === "string" && b.id ? b.id : `${groupName}-${win}`,
          groupName,
          label: winLabel,
          window: win,
          usedPct,
          remainingPct,
          resetTime,
          resetLabel,
          ...(b.disabled ? { disabled: true } : {}),
          summary: b.disabled
            ? `${groupName} · 已禁用`
            : `${groupName} · 剩余 ${remainingPct}%`,
        });
      }
    }
  }

  if (buckets.length === 0) return null;

  // Prefer primary Gemini group buckets for top-level summary bar, falling back to first non-disabled bucket
  const primary5h =
    buckets.find((b) => b.window === "5h" && !b.disabled && /gemini/i.test(b.groupName)) ??
    buckets.find((b) => b.window === "5h" && !b.disabled) ??
    null;
  const primaryWeekly =
    buckets.find((b) => b.window === "weekly" && !b.disabled && /gemini/i.test(b.groupName)) ??
    buckets.find((b) => b.window === "weekly" && !b.disabled) ??
    null;

  return {
    driver: "antigravity",
    available: true,
    source: "agy_cli_usage",
    fiveHourPct: primary5h ? primary5h.usedPct : null,
    fiveHourSummary: primary5h
      ? `${primary5h.groupName} · 剩余 ${primary5h.remainingPct}%`
      : "—",
    fiveHourReset: primary5h ? primary5h.resetLabel : "—",
    weeklyPct: primaryWeekly ? primaryWeekly.usedPct : null,
    weeklySummary: primaryWeekly
      ? `${primaryWeekly.groupName} · 剩余 ${primaryWeekly.remainingPct}%`
      : "—",
    weeklyReset: primaryWeekly ? primaryWeekly.resetLabel : "—",
    buckets,
    checkedAt: nowMs,
    cached: false,
    note: "官方 agy -p /usage --output-format json 实时查询（零 Token 提取）",
  };
}

/**
 * Pure parser for `claude -p "/usage" --output-format json` stdout.
 * Zero tokens consumed (`duration_api_ms: 0`, `total_cost_usd: 0`), returns exact
 * official Anthropic subscription quota percentages & reset times.
 */
export function parseClaudeUsageJson(
  stdout: string,
  nowMs = Date.now(),
): CliUsageResultDTO | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;

  let parsed: { result?: string; is_error?: boolean } | null = null;
  try {
    parsed = JSON.parse(trimmed) as { result?: string; is_error?: boolean };
  } catch {
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as {
          result?: string;
          is_error?: boolean;
        };
      } catch {
        return null;
      }
    }
  }
  if (!parsed || parsed.is_error || typeof parsed.result !== "string" || !parsed.result.trim()) {
    return null;
  }

  const lines = parsed.result.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const buckets: CliUsageBucketDTO[] = [];

  for (const line of lines) {
    // Matches e.g.:
    //   Current session: 1% used · resets Dec 11, 12:39pm (Asia/Taipei)
    //   Current session: 3% used · 1h 15m of 5h · resets Dec 13, 12am (Asia/Taipei)
    //   Current week (all models): 33% used · day 3 of 7 · resets Dec 17, 9am (Asia/Taipei)
    //   Current week (Fable): 0% used · resets Dec 17, 9am (Asia/Taipei)
    const m = line.match(
      /^(Current\s+[^:]+):\s*(\d+(?:\.\d+)?)%\s*(used|remaining|left)(?:.*?\bresets\s+(.+))?$/i,
    );
    if (!m) continue;
    const rawName = m[1]!.trim();
    const rawPct = Math.max(0, Math.min(100, Math.round(Number(m[2]))));
    const metricKind = (m[3] ?? "used").toLowerCase();
    const usedPct = metricKind === "used" ? rawPct : Math.max(0, Math.min(100, 100 - rawPct));
    const remainingPct = Math.max(0, Math.min(100, 100 - usedPct));
    const rawReset = (m[4] ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
    const resetLabel = rawReset || "—";

    let win: "5h" | "weekly" | "other" = "other";
    let label = rawName;
    let id = rawName.toLowerCase().replace(/[^a-z0-9]+/g, "-");

    if (/current\s+session/i.test(rawName)) {
      win = "5h";
      label = "会话 (5h)";
      id = "claude-session-5h";
    } else if (/^current\s+week(?:\s*\(\s*all\s+models\s*\))?$/i.test(rawName)) {
      win = "weekly";
      label = "每周 (全部模型)";
      id = "claude-weekly-all";
    } else {
      const subMatch = rawName.match(/current\s+week\s*\(([^)]+)\)/i);
      if (subMatch) {
        win = "other";
        label = `Weekly · ${subMatch[1]!.trim()}`;
        id = `claude-weekly-${subMatch[1]!.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      }
    }

    buckets.push({
      id,
      groupName: "Claude Code",
      label,
      window: win,
      usedPct,
      remainingPct,
      resetTime: null,
      resetLabel,
      summary: `剩余 ${remainingPct}%`,
    });
  }

  if (buckets.length === 0) return null;

  // Never borrow an unrelated sub-model bucket (e.g. Fable 0% used) for 5h or all-models weekly summary.
  const primary5h = buckets.find((b) => b.window === "5h") ?? null;
  const primaryWeekly = buckets.find((b) => b.window === "weekly") ?? null;

  return {
    driver: "claude",
    available: true,
    source: "claude_cli_usage",
    fiveHourPct: primary5h ? primary5h.usedPct : null,
    fiveHourSummary: primary5h ? `剩余 ${primary5h.remainingPct}%` : "—",
    fiveHourReset: primary5h ? primary5h.resetLabel : "—",
    weeklyPct: primaryWeekly ? primaryWeekly.usedPct : null,
    weeklySummary: primaryWeekly ? `剩余 ${primaryWeekly.remainingPct}%` : "—",
    weeklyReset: primaryWeekly ? primaryWeekly.resetLabel : "—",
    buckets,
    checkedAt: nowMs,
    cached: false,
    note: "官方 claude -p /usage --output-format json 实时查询（零 Token 消耗）",
  };
}

/**
 * Pure offline local scanner for Claude Code JSONL logs in `~/.claude-cli/projects` & `~/.claude/projects`.
 * Zero remote requests.
 */
export function scanClaudeLocalJsonlUsage(
  userHome = process.env.USERPROFILE ?? process.env.HOME ?? homedir(),
  nowMs = Date.now(),
): CliUsageResultDTO {
  const roots = [
    join(userHome, ".claude-cli", "projects"),
    join(userHome, ".claude", "projects"),
  ];

  const fiveHourCutoff = nowMs - FIVE_HOURS_MS;
  const weekCutoff = nowMs - SEVEN_DAYS_MS;

  let fiveHourTokens = 0;
  let weeklyTokens = 0;
  const fiveHourSessions = new Set<string>();
  const weeklySessions = new Set<string>();
  let filesScanned = 0;

  const visitDir = (dir: string, depth = 0) => {
    if (depth > 3 || !existsSync(dir)) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        visitDir(full, depth + 1);
      } else if (name.endsWith(".jsonl") && st.mtimeMs >= weekCutoff && st.size <= 16 * 1024 * 1024) {
        filesScanned++;
        if (filesScanned > 200) return;
        try {
          const content = readFileSync(full, "utf8");
          for (const line of content.split(/\r?\n/)) {
            if (!line || !line.includes('"usage"')) continue;
            try {
              const rec = JSON.parse(line) as {
                timestamp?: string;
                sessionId?: string;
                message?: {
                  usage?: {
                    input_tokens?: number;
                    output_tokens?: number;
                    cache_creation_input_tokens?: number;
                    cache_read_input_tokens?: number;
                  };
                };
              };
              const usage = rec.message?.usage;
              if (!usage) continue;
              const ts = rec.timestamp ? Date.parse(rec.timestamp) : st.mtimeMs;
              if (!Number.isFinite(ts) || ts < weekCutoff) continue;

              // Count billable/active tokens (input + output + cache creation; keep cache read light or sum all)
              const tok =
                (usage.input_tokens ?? 0) +
                (usage.output_tokens ?? 0) +
                (usage.cache_creation_input_tokens ?? 0) +
                (usage.cache_read_input_tokens ?? 0);
              if (tok <= 0) continue;

              const sid = rec.sessionId ?? name;
              weeklyTokens += tok;
              weeklySessions.add(sid);
              if (ts >= fiveHourCutoff) {
                fiveHourTokens += tok;
                fiveHourSessions.add(sid);
              }
            } catch {
              // ignore malformed line
            }
          }
        } catch {
          // ignore unreadable file
        }
      }
    }
  };

  for (const r of roots) {
    visitDir(r, 0);
  }

  // Local JSONL logs only contain token totals, NOT official subscription quota limits.
  // Never fabricate a fake remaining% (e.g. 100%) when official `/usage` is unavailable.
  return {
    driver: "claude",
    available: true,
    source: "claude_local_jsonl",
    fiveHourPct: null,
    fiveHourSummary:
      fiveHourTokens > 0
        ? `${formatCompactTokens(fiveHourTokens)} · ${fiveHourSessions.size} sessions`
        : "0 tokens (近 5h 无本地记录)",
    fiveHourReset: "滑动 5h 窗口",
    weeklyPct: null,
    weeklySummary:
      weeklyTokens > 0
        ? `${formatCompactTokens(weeklyTokens)} · ${weeklySessions.size} sessions`
        : "0 tokens (近 7d 无本地记录)",
    weeklyReset: "滑动 7d 窗口",
    buckets: [],
    checkedAt: nowMs,
    cached: false,
    note: "离线统计 ~/.claude-cli/projects & ~/.claude/projects（官方 /usage 不可用，不推算剩余百分比）",
  };
}

/**
 * Strips env vars that mark the daemon as running *inside* another Claude Code session.
 * Leaking them makes the child `claude` refuse to start (nested-session guard) or attach to
 * the parent's messaging socket / session id. Auth-related vars (ANTHROPIC_*, CLAUDE_CODE_OAUTH_TOKEN,
 * CLAUDE_CONFIG_DIR) are intentionally preserved.
 */
const NESTED_CLAUDE_ENV_KEYS = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS",
  "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
]);

export function sanitizeNestedClaudeEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    const upper = k.toUpperCase();
    if (NESTED_CLAUDE_ENV_KEYS.has(upper) || upper.startsWith("CLAUDE_CODE_MESSAGING_")) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Spawns a short-lived CLI probe under the Win32 JobObject guard with a hard timeout.
 * stdout/stderr are drained concurrently (sequential draining can deadlock when the child fills
 * the other pipe), and the timer + process tree are always reclaimed, including on exceptions.
 */
async function runCliProbe(opts: {
  cmd: string[];
  env: Record<string, string | undefined>;
  timeoutMs: number;
  guardKey: string;
  processRegistry: ProcessTreeRegistry;
}): Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean }> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const proc = Bun.spawn(opts.cmd, {
    cwd: tmpdir(),
    env: opts.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  try {
    opts.processRegistry.attach(opts.guardKey, proc.pid);
    timer = setTimeout(() => {
      timedOut = true;
      void opts.processRegistry.kill(opts.guardKey).catch(() => {});
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, opts.timeoutMs);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text().catch(() => ""),
      new Response(proc.stderr).text().catch(() => ""),
      proc.exited,
    ]);
    if (!timedOut) {
      opts.processRegistry.untrack(opts.guardKey, proc.pid);
    }
    return { stdout, stderr, exitCode, timedOut };
  } finally {
    if (timer) clearTimeout(timer);
    await opts.processRegistry.kill(opts.guardKey).catch(() => {});
  }
}

export type CliProbeRunner = typeof runCliProbe;

interface UsageProbeOutcome {
  result: CliUsageResultDTO;
  /** True when the failure was a timeout (first transient timeout stays uncached for 1 recovery retry). */
  timedOut: boolean;
}

export class CliUsageService {
  private readonly cliRegistry: CliSupplyRegistry;
  private readonly settingsRepo: SettingsRepo;
  private readonly processRegistry: ProcessTreeRegistry;
  private readonly probeRunner: CliProbeRunner;
  private readonly cache = new Map<
    CliDriverId,
    { fetchedAt: number; ttlMs: number; result: CliUsageResultDTO }
  >();
  private readonly failureStreak = new Map<CliDriverId, number>();
  private readonly inFlight = new Map<
    CliDriverId,
    { force: boolean; promise: Promise<CliUsageResultDTO> }
  >();

  constructor(deps: {
    cliRegistry: CliSupplyRegistry;
    settingsRepo: SettingsRepo;
    processRegistry: ProcessTreeRegistry;
    probeRunner?: CliProbeRunner;
  }) {
    this.cliRegistry = deps.cliRegistry;
    this.settingsRepo = deps.settingsRepo;
    this.processRegistry = deps.processRegistry;
    this.probeRunner = deps.probeRunner ?? runCliProbe;
  }

  public isAntigravityUsageEnabled(): boolean {
    const full = this.settingsRepo.getFullSettings();
    return full.antigravityUsageQuotaEnabled !== false;
  }

  public async getUsage(params?: {
    driver?: CliDriverId;
    force?: boolean;
  }): Promise<{
    antigravityUsageQuotaEnabled: boolean;
    usage: Partial<Record<CliDriverId, CliUsageResultDTO>>;
  }> {
    const agyEnabled = this.isAntigravityUsageEnabled();
    const force = Boolean(params?.force);

    if (params?.driver) {
      const res = await this.querySingle(params.driver, force, agyEnabled);
      return {
        antigravityUsageQuotaEnabled: agyEnabled,
        usage: { [params.driver]: res },
      };
    }

    const targets: CliDriverId[] = ["claude", "antigravity"];
    const entries = await Promise.all(
      targets.map(async (d) => [d, await this.querySingle(d, force, agyEnabled)] as const),
    );
    const usage: Partial<Record<CliDriverId, CliUsageResultDTO>> = {};
    for (const [d, res] of entries) {
      usage[d] = res;
    }
    return {
      antigravityUsageQuotaEnabled: agyEnabled,
      usage,
    };
  }

  private async querySingle(
    driver: CliDriverId,
    force: boolean,
    agyEnabled: boolean,
  ): Promise<CliUsageResultDTO> {
    if (driver === "antigravity" && !agyEnabled) {
      // Strict fail-closed: NEVER invoke agy /usage when user disabled the toggle!
      this.cache.delete("antigravity");
      return {
        driver: "antigravity",
        available: false,
        source: "disabled",
        fiveHourPct: null,
        fiveHourSummary: "已关闭 Antigravity 配额查询",
        fiveHourReset: "—",
        weeklyPct: null,
        weeklySummary: "可在 设置 → Providers 重新开启",
        weeklyReset: "—",
        buckets: [],
        checkedAt: Date.now(),
        cached: false,
        note: "fail-closed：已按用户设置关闭 agy /usage 查询",
      };
    }

    const now = Date.now();
    const cached = this.cache.get(driver);
    if (!force && cached && now - cached.fetchedAt < cached.ttlMs) {
      return { ...cached.result, cached: true };
    }

    if (force) {
      this.cache.delete(driver);
      this.failureStreak.delete(driver);
    }

    const pending = this.inFlight.get(driver);
    if (pending && (!force || pending.force)) return pending.promise;

    let entry: { force: boolean; promise: Promise<CliUsageResultDTO> } | null = null;
    const promise = (async (): Promise<CliUsageResultDTO> => {
      try {
        let outcome: UsageProbeOutcome;
        if (driver === "antigravity") {
          outcome = await this.probeAntigravityUsage();
        } else if (driver === "claude") {
          outcome = await this.probeClaudeUsage();
        } else {
          outcome = {
            timedOut: false,
            result: {
              driver,
              available: false,
              source: "unavailable",
              fiveHourPct: null,
              fiveHourSummary: "暂无本地用量统计",
              fiveHourReset: "—",
              weeklyPct: null,
              weeklySummary: "—",
              weeklyReset: "—",
              buckets: [],
              checkedAt: Date.now(),
              cached: false,
            },
          };
        }
        const { result, timedOut } = outcome;
        if (result.available && !isDegradedUsageResult(result)) {
          this.failureStreak.delete(driver);
          this.cache.set(driver, { fetchedAt: Date.now(), ttlMs: USAGE_CACHE_TTL_MS, result });
        } else {
          const streak = (this.failureStreak.get(driver) ?? 0) + 1;
          this.failureStreak.set(driver, streak);
          if (timedOut && streak === 1) {
            // Allow 1 immediate retry after a single transient timeout before backing off.
            this.cache.delete(driver);
          } else {
            const backoffExp = timedOut ? Math.max(0, streak - 2) : Math.max(0, streak - 1);
            const ttlMs = Math.min(
              USAGE_DEGRADED_MAX_BACKOFF_MS,
              USAGE_DEGRADED_CACHE_TTL_MS * 2 ** backoffExp,
            );
            this.cache.set(driver, { fetchedAt: Date.now(), ttlMs, result });
          }
        }
        return result;
      } finally {
        if (entry && this.inFlight.get(driver) === entry) {
          this.inFlight.delete(driver);
        }
      }
    })();

    entry = { force, promise };
    this.inFlight.set(driver, entry);
    return promise;
  }

  private async probeAntigravityUsage(): Promise<UsageProbeOutcome> {
    // Re-check fail-closed right before spawning
    if (!this.isAntigravityUsageEnabled()) {
      return {
        timedOut: false,
        result: {
          driver: "antigravity",
          available: false,
          source: "disabled",
          fiveHourPct: null,
          fiveHourSummary: "已关闭 Antigravity 配额查询",
          fiveHourReset: "—",
          weeklyPct: null,
          weeklySummary: "—",
          weeklyReset: "—",
          buckets: [],
          checkedAt: Date.now(),
          cached: false,
        },
      };
    }

    const supply = await this.cliRegistry.list(false);
    const agyItem = supply.find((d) => d.id === "antigravity");
    const exePath = agyItem?.installed ? agyItem.executablePath : null;
    if (!exePath) {
      return {
        timedOut: false,
        result: {
          driver: "antigravity",
          available: false,
          source: "unavailable",
          fiveHourPct: null,
          fiveHourSummary: "未安装 Antigravity (agy)",
          fiveHourReset: "—",
          weeklyPct: null,
          weeklySummary: "—",
          weeklyReset: "—",
          buckets: [],
          checkedAt: Date.now(),
          cached: false,
        },
      };
    }

    const guardKey = `cli-usage:antigravity:${Date.now()}`;
    const { cmd } = resolveWindowsCliExecutable(exePath, ["-p", "/usage", "--output-format", "json"]);
    const startedAt = Date.now();
    const timeoutSec = Math.round(AGY_USAGE_TIMEOUT_MS / 1000);

    try {
      const { stdout, stderr, exitCode, timedOut } = await this.probeRunner({
        cmd,
        env: { ...process.env, ...WINDOWS_BASE_AGENT_ENV },
        timeoutMs: AGY_USAGE_TIMEOUT_MS,
        guardKey,
        processRegistry: this.processRegistry,
      });
      const elapsedMs = Date.now() - startedAt;

      if (timedOut) {
        console.warn(
          `[CliUsageService] antigravity /usage probe timed out after ${elapsedMs}ms (limit=${AGY_USAGE_TIMEOUT_MS}ms)`,
        );
        return {
          timedOut: true,
          result: {
            driver: "antigravity",
            available: false,
            source: "unavailable",
            fiveHourPct: null,
            fiveHourSummary: `配额查询超时 (${timeoutSec}s)`,
            fiveHourReset: "—",
            weeklyPct: null,
            weeklySummary: "—",
            weeklyReset: "—",
            buckets: [],
            checkedAt: Date.now(),
            cached: false,
            error: `agy -p /usage timed out after ${timeoutSec}s`,
          },
        };
      }

      if (exitCode !== 0) {
        const stderrPreview = stderr.trim().slice(0, 200);
        console.warn(
          `[CliUsageService] antigravity /usage probe failed after ${elapsedMs}ms: exit=${exitCode}, stderr=${stderrPreview || "(empty)"}`,
        );
        return {
          timedOut: false,
          result: {
            driver: "antigravity",
            available: false,
            source: "unavailable",
            fiveHourPct: null,
            fiveHourSummary: `agy /usage 退出码 ${exitCode}`,
            fiveHourReset: "—",
            weeklyPct: null,
            weeklySummary: stderr.trim().slice(0, 120) || "请确认 agy 已登录",
            weeklyReset: "—",
            buckets: [],
            checkedAt: Date.now(),
            cached: false,
            error: stderr.trim() || `exit ${exitCode}`,
          },
        };
      }

      const parsed = parseAgyUsageJson(stdout, Date.now());
      if (!parsed) {
        console.warn(
          `[CliUsageService] antigravity /usage probe returned unparseable output after ${elapsedMs}ms`,
        );
        return {
          timedOut: false,
          result: {
            driver: "antigravity",
            available: false,
            source: "unavailable",
            fiveHourPct: null,
            fiveHourSummary: "无法解析 agy /usage 输出",
            fiveHourReset: "—",
            weeklyPct: null,
            weeklySummary: "—",
            weeklyReset: "—",
            buckets: [],
            checkedAt: Date.now(),
            cached: false,
            error: "Invalid JSON output from agy /usage",
          },
        };
      }
      return { timedOut: false, result: parsed };
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[CliUsageService] antigravity /usage probe threw after ${elapsedMs}ms: ${errMsg}`,
      );
      return {
        timedOut: false,
        result: {
          driver: "antigravity",
          available: false,
          source: "unavailable",
          fiveHourPct: null,
          fiveHourSummary: "查询异常",
          fiveHourReset: "—",
          weeklyPct: null,
          weeklySummary: "—",
          weeklyReset: "—",
          buckets: [],
          checkedAt: Date.now(),
          cached: false,
          error: errMsg,
        },
      };
    }
  }

  private async probeClaudeUsage(): Promise<UsageProbeOutcome> {
    const supply = await this.cliRegistry.list(false);
    const claudeItem = supply.find((d) => d.id === "claude");
    const exePath = claudeItem?.installed ? claudeItem.executablePath : null;
    if (!exePath) {
      return { timedOut: false, result: scanClaudeLocalJsonlUsage() };
    }

    const guardKey = `cli-usage:claude:${Date.now()}`;
    const { cmd } = resolveWindowsCliExecutable(exePath, ["-p", "/usage", "--output-format", "json"]);
    const startedAt = Date.now();

    try {
      const { stdout, stderr, exitCode, timedOut } = await this.probeRunner({
        cmd,
        env: sanitizeNestedClaudeEnv({ ...process.env, ...WINDOWS_BASE_AGENT_ENV }),
        timeoutMs: CLAUDE_USAGE_TIMEOUT_MS,
        guardKey,
        processRegistry: this.processRegistry,
      });
      const elapsedMs = Date.now() - startedAt;
      if (timedOut) {
        console.warn(
          `[CliUsageService] claude /usage probe timed out after ${elapsedMs}ms (limit=${CLAUDE_USAGE_TIMEOUT_MS}ms); falling back to local JSONL`,
        );
        return { timedOut: true, result: scanClaudeLocalJsonlUsage() };
      }
      if (exitCode !== 0) {
        const stderrPreview = stderr.trim().slice(0, 200);
        console.warn(
          `[CliUsageService] claude /usage probe failed after ${elapsedMs}ms: exit=${exitCode}, stderr=${stderrPreview || "(empty)"}; falling back to local JSONL`,
        );
        return { timedOut: false, result: scanClaudeLocalJsonlUsage() };
      }
      const parsed = parseClaudeUsageJson(stdout, Date.now());
      if (parsed) return { timedOut: false, result: parsed };
      console.warn(
        `[CliUsageService] claude /usage probe returned unparseable output after ${elapsedMs}ms; falling back to local JSONL`,
      );
      return { timedOut: false, result: scanClaudeLocalJsonlUsage() };
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[CliUsageService] claude /usage probe threw after ${elapsedMs}ms: ${errMsg}; falling back to local JSONL`,
      );
      return { timedOut: false, result: scanClaudeLocalJsonlUsage() };
    }
  }
}
