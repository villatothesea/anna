/**
 * Lightweight zero-raw-text development telemetry probe for Orchestration V2 & Memory V2.
 *
 * Security & privacy invariant:
 * - NEVER logs prompts, user messages, replies, file paths, or memory contents.
 * - ONLY emits whitelisted event names, numeric counters/timings, and bounded enum identifiers.
 * - Controlled by `ANNA_ORCH_V2_PROBE` (enabled by default in dev unless explicitly `"0"` / `"false"`).
 * - Automatically rotates `~/.anna/logs/orch-v2-probe.jsonl` once it exceeds 4 MiB so disk stays bounded.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { resolveAnnaFeatureFlags } from "@anna/shared";

export const ORCH_V2_PROBE_FILENAME = "orch-v2-probe.jsonl";
export const ORCH_V2_PROBE_MAX_BYTES = 4 * 1024 * 1024; // 4 MiB active + 1 rotated backup (<= 8 MiB total)

export type OrchV2ProbeEvent =
  | {
      event: "memory_pack_assembled";
      l0_chars: number;
      memory_pack_chars: number;
      memory_pack_dedup_hit: 0 | 1;
      l1_count?: number;
      l2_count?: number;
      l3_count?: number;
      domain?: string;
    }
  | {
      event: "autowake_dispatched";
      autowake_wave_size: number;
      join_group_coalesced?: 0 | 1;
      saved_wakes?: number;
    }
  | {
      event: "model_429_fallback";
      auto_fallback_count: number;
      cooldown_ms: number;
      from_cli?: string;
      from_model?: string;
      to_cli?: string;
      to_model?: string;
    }
  | {
      event: "envelope_rejected";
      envelope_reject_count: number;
      reason_code: string;
    }
  | {
      event: "forward_zero_copy";
      forward_zero_copy_chars: number;
      seq_id?: number;
    }
  | {
      event: "script_release_dispatched";
      script_release_mcp_ms: number;
      async_mode: 0 | 1;
    }
  | {
      event: "memory_consolidate";
      deduped: number;
      superseded: number;
      expired: number;
      l0_demoted: number;
      duration_ms: number;
    };

export type OrchV2ProbeRecord = OrchV2ProbeEvent & { ts: number };

const SAFE_ENUM_TOKEN_RE = /^[A-Za-z0-9_.:/-]{1,64}$/;

let defaultProbeLogsDir: string | null = null;

export function setDefaultOrchV2ProbeLogsDir(logsDir: string | null): void {
  defaultProbeLogsDir = logsDir && logsDir.trim() ? logsDir.trim() : null;
}

function detectBuildMetaPublicFromEnv(): boolean {
  const metaPath = process.env.ANNA_BUILD_META?.trim() || process.env.ANNA_BUILD_META_PATH?.trim();
  if (!metaPath || !existsSync(metaPath)) return false;
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as { releaseChannel?: unknown };
    return parsed?.releaseChannel === "public";
  } catch {
    return false;
  }
}

export function isOrchV2ProbeEnabled(explicitEnabled?: boolean): boolean {
  if (typeof explicitEnabled === "boolean") {
    return explicitEnabled;
  }
  return resolveAnnaFeatureFlags({
    env: process.env,
    buildMetaPublic: detectBuildMetaPublicFromEnv(),
  }).v2Probe;
}

export function resolveOrchV2ProbePath(overrideLogsDir?: string | null): string {
  const envPath = process.env.ANNA_ORCH_V2_PROBE_PATH?.trim();
  if (envPath) return envPath;
  const dir = overrideLogsDir?.trim() || defaultProbeLogsDir || join(homedir(), ".anna", "logs");
  return join(dir, ORCH_V2_PROBE_FILENAME);
}

function sanitizeSafeToken(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_ENUM_TOKEN_RE.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeFiniteNumber(raw: unknown, fallback = 0): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.round(raw * 1000) / 1000;
}

function sanitizeProbeRecord(input: OrchV2ProbeEvent, ts: number): Record<string, number | string> {
  const out: Record<string, number | string> = {
    ts: Math.floor(ts),
    event: input.event,
  };
  for (const [k, v] of Object.entries(input)) {
    if (k === "event" || v === undefined || v === null) continue;
    if (typeof v === "number") {
      out[k] = sanitizeFiniteNumber(v);
    } else if (typeof v === "boolean") {
      out[k] = v ? 1 : 0;
    } else if (typeof v === "string") {
      const safe = sanitizeSafeToken(v);
      if (safe !== undefined) {
        out[k] = safe;
      }
    }
  }
  return out;
}

function rotateIfNeeded(filePath: string): void {
  try {
    if (!existsSync(filePath)) return;
    const st = statSync(filePath);
    if (st.size >= ORCH_V2_PROBE_MAX_BYTES) {
      renameSync(filePath, `${filePath}.1`);
    }
  } catch {
    // Non-fatal rotation guard
  }
}

export function recordOrchV2Probe(
  payload: OrchV2ProbeEvent,
  opts?: { logsDir?: string | null; now?: number; enabled?: boolean },
): boolean {
  if (!isOrchV2ProbeEnabled(opts?.enabled)) return false;
  try {
    const filePath = resolveOrchV2ProbePath(opts?.logsDir);
    mkdirSync(dirname(filePath), { recursive: true });
    rotateIfNeeded(filePath);
    const sanitized = sanitizeProbeRecord(payload, opts?.now ?? Date.now());
    appendFileSync(filePath, `${JSON.stringify(sanitized)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}
