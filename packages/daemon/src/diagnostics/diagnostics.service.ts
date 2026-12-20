/**
 * Wave 3 O-P1-3: One-Click Redacted Diagnostics Bundle & Lightweight Event Loop Lag Ring.
 *
 * Strict memory & privacy invariants:
 * - ZERO `.cpuprofile` generation (never spikes V8/JSC memory or writes multi-MB profiles).
 * - Bounded circular ring buffer (`maxSamples = 64`) recording ONLY event-loop stalls > 150ms.
 * - Strict secret redaction: strips Bearer tokens, `sk-*` API keys, auth headers, passwords,
 *   and device tokens before writing the diagnostics JSON bundle.
 */
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DiagnosticsBundleResultDTO, EventLoopLagSampleDTO } from "@anna/shared";
import { readProcessMemoryCounters } from "../utils/win32-memory.ts";

export const DEFAULT_EVENT_LOOP_LAG_THRESHOLD_MS = 150;
export const DEFAULT_EVENT_LOOP_LAG_RING_CAPACITY = 64;

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /Bearer\s+[A-Za-z0-9._\-~+/]+=*/gi,
  /Basic\s+[A-Za-z0-9+/]{8,}=*/gi,
  /\bsk-[A-Za-z0-9_\-]{12,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\bglpat-[A-Za-z0-9_\-]{12,}/g,
  /\bAIza[0-9A-Za-z_\-]{20,}/g,
  /\bxox[baprs]-[0-9A-Za-z\-]{10,}/g,
  /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+:)([^@\s]+)(@)/g,
  /([?&](?:token|auth_token|authToken|api_key|apiKey|access_token|secret)=)([^&\s"'<>]+)/gi,
  /("(?:apiKey|api_key|authToken|auth_token|deviceToken|device_token|relaySecret|password|secret|token)"\s*:\s*")([^"]+)(")/gi,
];

function readLogTailBounded(filePath: string, maxBytes = 32 * 1024): string {
  const st = statSync(filePath);
  if (st.size <= 0) return "";
  const len = Math.min(st.size, maxBytes);
  const start = Math.max(0, st.size - len);
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = readSync(fd, buf, 0, len, start);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export function redactSensitiveText(input: string): { text: string; redactedCount: number } {
  let out = input;
  let redactedCount = 0;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (...args) => {
      redactedCount += 1;
      // Preserve prefix/suffix wrappers when capturing groups exist
      if (args.length >= 4 && typeof args[1] === "string" && typeof args[3] === "string") {
        return `${args[1]}[REDACTED]${args[3]}`;
      }
      if (args.length >= 3 && typeof args[1] === "string" && typeof args[2] === "string") {
        return `${args[1]}[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }
  return { text: out, redactedCount };
}

/**
 * Ultra-lightweight bounded ring buffer tracking event-loop lag > 150ms (0 heavy profiling).
 */
export class EventLoopLagRing {
  public readonly thresholdMs: number;
  public readonly capacity: number;
  private readonly samples: EventLoopLagSampleDTO[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private expectedNextMs = 0;

  constructor(options?: { thresholdMs?: number; capacity?: number }) {
    this.thresholdMs = options?.thresholdMs ?? DEFAULT_EVENT_LOOP_LAG_THRESHOLD_MS;
    this.capacity = Math.max(8, Math.min(256, options?.capacity ?? DEFAULT_EVENT_LOOP_LAG_RING_CAPACITY));
  }

  public start(intervalMs = 1000): void {
    if (this.timer) return;
    this.expectedNextMs = Date.now() + intervalMs;
    this.timer = setInterval(() => {
      const now = Date.now();
      const lagMs = Math.max(0, now - this.expectedNextMs);
      this.expectedNextMs = now + intervalMs;
      if (lagMs >= this.thresholdMs) {
        this.record(lagMs, now);
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public record(lagMs: number, ts = Date.now()): void {
    if (lagMs < this.thresholdMs) return;
    if (this.samples.length >= this.capacity) {
      this.samples.shift();
    }
    this.samples.push({ ts, lagMs: Math.round(lagMs) });
  }

  public snapshot(): {
    thresholdMs: number;
    capacity: number;
    samples: EventLoopLagSampleDTO[];
    maxLagMs: number;
  } {
    let maxLagMs = 0;
    for (const s of this.samples) {
      if (s.lagMs > maxLagMs) maxLagMs = s.lagMs;
    }
    return {
      thresholdMs: this.thresholdMs,
      capacity: this.capacity,
      samples: [...this.samples],
      maxLagMs,
    };
  }
}

export class DiagnosticsService {
  private readonly dataDir: string;
  private readonly lagRing: EventLoopLagRing;
  private readonly collectSnapshot: () => Record<string, unknown>;

  constructor(deps: {
    dataDir: string;
    lagRing: EventLoopLagRing;
    collectSnapshot: () => Record<string, unknown>;
  }) {
    this.dataDir = deps.dataDir;
    this.lagRing = deps.lagRing;
    this.collectSnapshot = deps.collectSnapshot;
  }

  public getEventLoopLagSnapshot() {
    return this.lagRing.snapshot();
  }

  public exportRedactedBundle(options?: { includeRecentLogs?: boolean }): DiagnosticsBundleResultDTO {
    const generatedAt = Date.now();
    const memCounters = readProcessMemoryCounters();
    const lag = this.lagRing.snapshot();
    let recentLogTail: string | null = null;
    if (options?.includeRecentLogs) {
      // R2-P1-09: Include real `annaHome/annad.log` path & read ONLY last 32 KiB via bounded fd seek
      const logCandidates = [
        join(this.dataDir, "..", "annad.log"),
        join(this.dataDir, "annad.log"),
        join(this.dataDir, "..", "logs", "annad.log"),
      ];
      for (const candidate of logCandidates) {
        if (existsSync(candidate)) {
          try {
            recentLogTail = readLogTailBounded(candidate, 32 * 1024);
            break;
          } catch {
            // ignore unreadable log
          }
        }
      }
    }
    const rawBundle = {
      schemaVersion: 1,
      generatedAt,
      platform: process.platform,
      arch: process.arch,
      bunVersion: typeof Bun !== "undefined" ? Bun.version : null,
      memory: {
        privateUsageBytes: memCounters?.privateBytes ?? null,
        workingSetBytes: memCounters?.workingSetBytes ?? null,
        rssBytes: process.memoryUsage().rss,
        heapUsedBytes: process.memoryUsage().heapUsed,
      },
      eventLoopLag: lag,
      snapshot: this.collectSnapshot(),
      ...(recentLogTail !== null ? { recentLogsTail: recentLogTail } : {}),
    };

    const rawJson = JSON.stringify(rawBundle, null, 2);
    const { text: redactedJson, redactedCount } = redactSensitiveText(rawJson);

    const outDir = join(this.dataDir, "diagnostics");
    mkdirSync(outDir, { recursive: true });
    const bundlePath = join(outDir, `anna-doctor-${generatedAt}.json`);
    writeFileSync(bundlePath, redactedJson, "utf8");

    return {
      bundlePath,
      generatedAt,
      sizeBytes: Buffer.byteLength(redactedJson, "utf8"),
      privateUsageBytes: memCounters?.privateBytes ?? null,
      eventLoopLagCount: lag.samples.length,
      maxEventLoopLagMs: lag.maxLagMs,
      redactedFieldsCount: redactedCount,
    };
  }
}
