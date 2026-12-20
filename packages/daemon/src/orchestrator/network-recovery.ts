/**
 * Network Outage Detection & Automatic In-Place Session Recovery (#17).
 *
 * When ANNA, a Project Captain, or a Sub-Agent turn is interrupted by a transient upstream
 * network outage (thrown error OR pure CLI network-disconnect text output), this manager:
 *  1. Records the interrupted session in memory (preserving externalSid, worktreePath & prompt;
 *     never resetting code or triggering stall/retry decision cards).
 *  2. Emits a gentle non-blocking system message to the conversation.
 *  3. Runs lightweight backoff connectivity probes (bounded by maxRetries / maxProbeAttempts,
 *     with injectable probe function for unit tests).
 *  4. Once connectivity returns, resumes all suspended sessions in-place via `onResumeSession`.
 */
import type { AgentTurnResult } from "../harness/driver.interface.ts";
import type { RecoveryRepo } from "../db/repos/recovery.repo.ts";

export type RecoveryChannel = "anna" | "project" | "sub_agent";

export interface InterruptedSessionRecord {
  conversationKey: string;
  channel: RecoveryChannel;
  projectId: string | null;
  subAgentId: string | null;
  /** Original CLI external session ID (preserved, never reset). */
  externalSid: string | null;
  /** Original worktree path for sub-agents (preserved, never reset). */
  worktreePath: string | null;
  /** The prompt / intent that was interrupted. */
  originalPrompt: string;
  /** Concise network error reason. */
  errorReason: string;
  /** Number of auto-resume attempts already dispatched for this session. */
  attempts: number;
  /** Timestamp when first interrupted in this outage cycle. */
  interruptedAt: number;
  /** Timestamp of most recent interruption. */
  lastInterruptedAt: number;
}

export interface NetworkSystemNotice {
  channel: RecoveryChannel;
  projectId: string | null;
  subAgentId: string | null;
  subtag: string;
  tone: "amber" | "green" | "red";
  contentMd: string;
}

export type NetworkProbeFn = () => Promise<boolean>;

export interface NetworkRecoveryOptions {
  /** Maximum auto-resume dispatches per interrupted session before giving up (default: 3). */
  maxRetries?: number;
  /** Maximum consecutive failed connectivity probes before pausing the probe loop (default: 10). */
  maxProbeAttempts?: number;
  /** Backoff delays in ms between consecutive connectivity probes. */
  probeBackoffMs?: readonly number[];
  /** Connectivity probe function (override in tests). */
  probe?: NetworkProbeFn;
  /** Optional SQLite recovery ledger for persisting outages across daemon restarts. */
  recoveryRepo?: RecoveryRepo;
  /** Emits a gentle system notice into the interrupted conversation. */
  onNotifySystemMessage?: (notice: NetworkSystemNotice) => void;
  /** Invoked when connectivity is restored to resume a suspended session in-place. */
  onResumeSession?: (record: InterruptedSessionRecord, resumePrompt: string) => Promise<void> | void;
  /** Invoked once after connectivity returns and pending sessions have been dispatched. */
  onNetworkRestored?: () => Promise<void> | void;
  /** Invoked when a suspended session exhausts connectivity probes and is dropped from auto-recovery. */
  onRecoveryExhausted?: (
    record: InterruptedSessionRecord,
    reason: "retries_exhausted" | "probe_exhausted",
  ) => void;
}

export interface RecordInterruptionInput {
  conversationKey: string;
  channel: RecoveryChannel;
  projectId: string | null;
  subAgentId: string | null;
  externalSid: string | null;
  worktreePath: string | null;
  originalPrompt: string;
  errorReason: string;
}

export interface RecordInterruptionResult {
  scheduled: boolean;
  exhausted: boolean;
  attempts: number;
  maxRetries: number;
}

const DEFAULT_MAX_RETRIES = 1;
const DEFAULT_MAX_PROBE_ATTEMPTS = 4;
const DEFAULT_PROBE_BACKOFF_MS: readonly number[] = [5_000, 10_000, 15_000, 25_000];

/** Patterns matching typical upstream network & ACP transport disconnect errors. */
const NETWORK_ERROR_PATTERNS: readonly RegExp[] = [
  /network issue connecting to the server/i,
  /\bECONNRESET\b/i,
  /\bETIMEDOUT\b/i,
  /\bENOTFOUND\b/i,
  /\bEAI_AGAIN\b/i,
  /\bENETUNREACH\b/i,
  /\bEHOSTUNREACH\b/i,
  /\bECONNABORTED\b/i,
  /\bEPIPE\b/i,
  /\bERR_SOCKET_CONNECTION_TIMEOUT\b/i,
  /\bfetch failed\b/i,
  /\bsocket hang up\b/i,
  /client network socket disconnected/i,
  /tls handshake timeout/i,
  /unable to connect to the server/i,
  /connection reset by peer/i,
  /stream disconnected before completion/i,
  /upstream connect error/i,
  /the internet connection appears to be offline/i,
  /getaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN)/i,
  /network error(?:\s+occurred|\s+while|\s*:|$)/i,
  /failed to fetch\b/i,
  /acp connection closed/i,
  /\b(?:acp|transport|stream)\s+(?:connection\s+)?(?:closed|dropped|disconnected|terminated)\b/i,
  /\bconnection\s+(?:closed|dropped|terminated)\b/i,
  /\bbroken\s+pipe\b/i,
  /\bunexpected\s+eof\b/i,
  /\bgrpc\b.*\b(?:unavailable|deadline_exceeded)\b/i,
  /\b(?:502|503|504)\s+(?:bad gateway|service unavailable|gateway timeout)\b/i,
];

function compactReason(raw: string): string {
  const single = raw.replace(/\s+/g, " ").trim();
  return single.length > 180 ? `${single.slice(0, 180).trimEnd()}…` : single;
}

/**
 * Returns true if the given error text contains a known upstream network disconnect signature.
 */
export function isNetworkErrorText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return NETWORK_ERROR_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * Inspects a thrown error (including nested `cause` / Node `code`) for transient network failure.
 * Returns a concise error summary if it is a network disconnect, or `null` otherwise.
 */
export function detectNetworkDisconnectFromError(err: unknown): string | null {
  if (!err) return null;
  const parts: string[] = [];
  if (err instanceof Error) {
    if (err.message) parts.push(err.message);
    const errWithCode = err as Error & { code?: unknown; cause?: unknown };
    if (typeof errWithCode.code === "string" && errWithCode.code) {
      parts.push(errWithCode.code);
    }
    if (errWithCode.cause) {
      if (errWithCode.cause instanceof Error) {
        if (errWithCode.cause.message) parts.push(errWithCode.cause.message);
        const causeCode = (errWithCode.cause as Error & { code?: unknown }).code;
        if (typeof causeCode === "string" && causeCode) parts.push(causeCode);
      } else if (typeof errWithCode.cause === "string") {
        parts.push(errWithCode.cause);
      } else if (typeof errWithCode.cause === "object") {
        const causeObj = errWithCode.cause as { message?: unknown; code?: unknown };
        if (typeof causeObj.message === "string" && causeObj.message) parts.push(causeObj.message);
        if (typeof causeObj.code === "string" && causeObj.code) parts.push(causeObj.code);
      }
    }
  } else if (typeof err === "string") {
    parts.push(err);
  } else if (typeof err === "object") {
    const obj = err as { message?: unknown; code?: unknown };
    if (typeof obj.message === "string") parts.push(obj.message);
    if (typeof obj.code === "string") parts.push(obj.code);
  }

  const combined = parts.filter(Boolean).join(" | ").trim();
  if (!combined) return null;
  return isNetworkErrorText(combined) ? compactReason(combined) : null;
}

/**
 * Inspects a completed CLI turn result for upstream network disconnect errors.
 *
 * Handles both:
 *  - non-zero exit code with network error output
 *  - exitCode === 0 when the CLI caught the network outage internally and emitted a short
 *    pure network-disconnect error message (while avoiding false positives on normal multi-paragraph
 *    or code-containing engineering replies that merely discuss network errors).
 */
export function detectNetworkDisconnectFromTurnResult(
  result: Pick<AgentTurnResult, "text" | "exitCode" | "aborted">,
): string | null {
  if (result.aborted) return null;
  const trimmed = (result.text ?? "").trim();
  if (!trimmed) return null;

  if (result.exitCode !== 0) {
    return isNetworkErrorText(trimmed) ? compactReason(trimmed) : null;
  }

  // Exit code 0: only treat as network disconnect when output is a short pure error message
  // (no fenced code blocks, no markdown headings, <= 450 chars, <= 6 non-empty lines).
  if (trimmed.length > 450) return null;
  if (trimmed.includes("```") || /^#{1,6}\s/m.test(trimmed)) return null;
  const nonEmptyLines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (nonEmptyLines.length > 6) return null;

  return isNetworkErrorText(trimmed) ? compactReason(trimmed) : null;
}

/**
 * Builds the in-place continuation prompt sent once connectivity recovers.
 */
export function buildNetworkResumePrompt(record: InterruptedSessionRecord): string {
  const excerpt = record.originalPrompt.trim();
  const cappedIntent =
    excerpt.length > 1200 ? `${excerpt.slice(0, 1200).trimEnd()}…` : excerpt;
  return [
    "[ANNA Network Recovery] 上一轮执行因上游网络瞬断意外中断，现网络已恢复连通。",
    "你的原会话上下文与当前 worktree/代码改动均已完整保留（未重置任何代码）。请从中断处继续完成上一轮未完成的任务：",
    "",
    cappedIntent,
  ].join("\n");
}

/**
 * Default lightweight connectivity probe (HEAD request with 3s timeout, two endpoints).
 */
export async function defaultNetworkProbe(): Promise<boolean> {
  const endpoints = [
    "https://connectivitycheck.gstatic.com/generate_204",
    "https://www.cloudflare.com/cdn-cgi/trace",
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        method: "HEAD",
        signal: AbortSignal.timeout(3_000),
      });
      if (res.status > 0 && res.status < 500) {
        return true;
      }
    } catch {
      // try next endpoint
    }
  }
  return false;
}

export class NetworkRecoveryManager {
  private readonly maxRetries: number;
  private readonly maxProbeAttempts: number;
  private readonly probeBackoffMs: readonly number[];
  private probeFn: NetworkProbeFn;
  private recoveryRepo?: RecoveryRepo;
  private notifyFn?: (notice: NetworkSystemNotice) => void;
  private resumeFn?: (record: InterruptedSessionRecord, resumePrompt: string) => Promise<void> | void;
  private restoredFn?: () => Promise<void> | void;
  private recoveryExhaustedFn?: (
    record: InterruptedSessionRecord,
    reason: "retries_exhausted" | "probe_exhausted",
  ) => void;

  /** Active sessions currently waiting for network recovery, keyed by conversationKey. */
  private readonly pendingSessions = new Map<string, InterruptedSessionRecord>();
  /** Cumulative auto-resume attempts in the current outage cycle per conversationKey. */
  private readonly sessionAttempts = new Map<string, number>();

  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private probeInFlight = false;
  private consecutiveProbeFailures = 0;
  private stopped = false;

  constructor(options?: NetworkRecoveryOptions) {
    this.maxRetries = Math.max(1, options?.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.maxProbeAttempts = Math.max(1, options?.maxProbeAttempts ?? DEFAULT_MAX_PROBE_ATTEMPTS);
    this.probeBackoffMs =
      options?.probeBackoffMs && options.probeBackoffMs.length > 0
        ? options.probeBackoffMs
        : DEFAULT_PROBE_BACKOFF_MS;
    this.probeFn = options?.probe ?? defaultNetworkProbe;
    this.recoveryRepo = options?.recoveryRepo;
    this.notifyFn = options?.onNotifySystemMessage;
    this.resumeFn = options?.onResumeSession;
    this.restoredFn = options?.onNetworkRestored;
    this.recoveryExhaustedFn = options?.onRecoveryExhausted;
  }

  public setRecoveryRepo(repo: RecoveryRepo): void {
    this.recoveryRepo = repo;
  }

  public setProbe(probe: NetworkProbeFn): void {
    this.probeFn = probe;
  }

  public async probeConnectivity(): Promise<boolean> {
    try {
      return await this.probeFn();
    } catch {
      return false;
    }
  }

  public setAttemptCount(conversationKey: string, attempts: number): void {
    if (attempts <= 0) {
      this.sessionAttempts.delete(conversationKey);
    } else {
      this.sessionAttempts.set(conversationKey, attempts);
    }
  }

  public setHandlers(handlers: {
    onNotifySystemMessage?: (notice: NetworkSystemNotice) => void;
    onResumeSession?: (record: InterruptedSessionRecord, resumePrompt: string) => Promise<void> | void;
    onNetworkRestored?: () => Promise<void> | void;
    onRecoveryExhausted?: (
      record: InterruptedSessionRecord,
      reason: "retries_exhausted" | "probe_exhausted",
    ) => void;
  }): void {
    if (handlers.onNotifySystemMessage) this.notifyFn = handlers.onNotifySystemMessage;
    if (handlers.onResumeSession) this.resumeFn = handlers.onResumeSession;
    if (handlers.onNetworkRestored) this.restoredFn = handlers.onNetworkRestored;
    if (handlers.onRecoveryExhausted) this.recoveryExhaustedFn = handlers.onRecoveryExhausted;
  }

  public listPendingSessions(): InterruptedSessionRecord[] {
    return Array.from(this.pendingSessions.values()).map((r) => ({ ...r }));
  }

  public getPendingSession(conversationKey: string): InterruptedSessionRecord | null {
    const rec = this.pendingSessions.get(conversationKey);
    return rec ? { ...rec } : null;
  }

  public getAttemptCount(conversationKey: string): number {
    return this.sessionAttempts.get(conversationKey) ?? 0;
  }

  public isProbing(): boolean {
    return this.probeTimer !== null || this.probeInFlight;
  }

  /**
   * Called when a conversation finishes a turn cleanly without network errors:
   * clears any pending recovery state and resets its retry counter.
   */
  public markSessionHealthy(conversationKey: string): void {
    this.pendingSessions.delete(conversationKey);
    this.sessionAttempts.delete(conversationKey);
    this.recoveryRepo?.markCompleted(conversationKey);
    if (this.pendingSessions.size === 0) {
      this.clearProbeTimer();
      this.consecutiveProbeFailures = 0;
    }
  }

  /**
   * Cancels pending recovery for a conversation (e.g. user explicitly aborted or sent manual input).
   */
  public cancelSession(conversationKey: string): boolean {
    const existed = this.pendingSessions.delete(conversationKey);
    this.sessionAttempts.delete(conversationKey);
    this.recoveryRepo?.cancelWaitingNetwork(conversationKey);
    if (this.pendingSessions.size === 0) {
      this.clearProbeTimer();
      this.consecutiveProbeFailures = 0;
    }
    return existed;
  }

  /**
   * Hydrates a persisted interrupted session (from startup recovery after daemon restart while
   * offline or still waiting on network) into the active backoff probe loop without losing attempts.
   */
  public hydratePendingSession(
    input: RecordInterruptionInput & {
      attempts?: number;
      maxRetries?: number;
      interruptedAt?: number;
      notify?: boolean;
      customNoticeMd?: string;
    },
  ): RecordInterruptionResult {
    const effectiveMaxRetries = Math.max(1, input.maxRetries ?? this.maxRetries);
    const attemptsSoFar = Math.max(
      this.sessionAttempts.get(input.conversationKey) ?? 0,
      input.attempts ?? 0,
    );
    if (this.stopped) {
      return {
        scheduled: false,
        exhausted: false,
        attempts: attemptsSoFar,
        maxRetries: effectiveMaxRetries,
      };
    }

    if (attemptsSoFar >= effectiveMaxRetries) {
      this.pendingSessions.delete(input.conversationKey);
      this.sessionAttempts.set(input.conversationKey, attemptsSoFar);
      this.recoveryRepo?.markExhausted(input.conversationKey, input.errorReason);
      return {
        scheduled: false,
        exhausted: true,
        attempts: attemptsSoFar,
        maxRetries: effectiveMaxRetries,
      };
    }

    const now = Date.now();
    this.sessionAttempts.set(input.conversationKey, attemptsSoFar);
    const record: InterruptedSessionRecord = {
      conversationKey: input.conversationKey,
      channel: input.channel,
      projectId: input.projectId,
      subAgentId: input.subAgentId,
      externalSid: input.externalSid,
      worktreePath: input.worktreePath,
      originalPrompt: input.originalPrompt,
      errorReason: input.errorReason,
      attempts: attemptsSoFar,
      interruptedAt: input.interruptedAt ?? now,
      lastInterruptedAt: now,
    };

    this.pendingSessions.set(input.conversationKey, record);
    this.consecutiveProbeFailures = 0;

    this.recoveryRepo?.markWaitingNetwork({
      conversationKey: record.conversationKey,
      channel: record.channel,
      projectId: record.projectId,
      subAgentId: record.subAgentId,
      originalPrompt: record.originalPrompt,
      externalSid: record.externalSid,
      worktreePath: record.worktreePath,
      errorReason: record.errorReason,
      attempts: attemptsSoFar,
      maxRetries: effectiveMaxRetries,
    });

    if (input.notify) {
      this.notifyFn?.({
        channel: input.channel,
        projectId: input.projectId,
        subAgentId: input.subAgentId,
        subtag: "网络恢复",
        tone: "amber",
        contentMd:
          input.customNoticeMd ??
          `检测到服务重启且当前网络未就绪（${input.errorReason}），恢复连通后将自动原地续跑（第 ${attemptsSoFar + 1}/${effectiveMaxRetries} 次，保留原会话与代码进度）。`,
      });
    }

    this.scheduleNextProbe();
    return {
      scheduled: true,
      exhausted: false,
      attempts: attemptsSoFar,
      maxRetries: effectiveMaxRetries,
    };
  }

  /**
   * Records a turn that was interrupted by an upstream network disconnect.
   * Preserves sessionId, worktreePath, and unfinished prompt without resetting code.
   */
  public recordInterruption(input: RecordInterruptionInput): RecordInterruptionResult {
    if (this.stopped) {
      return {
        scheduled: false,
        exhausted: false,
        attempts: this.getAttemptCount(input.conversationKey),
        maxRetries: this.maxRetries,
      };
    }

    const persisted = this.recoveryRepo?.getByConversationKey(input.conversationKey);
    const attemptsSoFar = Math.max(
      this.sessionAttempts.get(input.conversationKey) ?? 0,
      persisted && ["active", "waiting_network", "resuming"].includes(persisted.status)
        ? persisted.attempts
        : 0,
    );
    if (attemptsSoFar >= this.maxRetries) {
      this.pendingSessions.delete(input.conversationKey);
      this.recoveryRepo?.markExhausted(input.conversationKey, input.errorReason);
      this.notifyFn?.({
        channel: input.channel,
        projectId: input.projectId,
        subAgentId: input.subAgentId,
        subtag: "网络恢复",
        tone: "amber",
        contentMd: `检测到网络中断（${input.errorReason}），已达到自动续跑上限（${this.maxRetries} 次）。当前会话与代码进度已完整保留，请待网络稳定后手动发送消息继续。`,
      });
      return {
        scheduled: false,
        exhausted: true,
        attempts: attemptsSoFar,
        maxRetries: this.maxRetries,
      };
    }

    const now = Date.now();
    const existing = this.pendingSessions.get(input.conversationKey);
    const persistedOriginalPrompt =
      persisted &&
      ["active", "waiting_network", "resuming"].includes(persisted.status) &&
      persisted.originalPrompt.trim().length > 0
        ? persisted.originalPrompt
        : null;
    const record: InterruptedSessionRecord = {
      conversationKey: input.conversationKey,
      channel: input.channel,
      projectId: input.projectId,
      subAgentId: input.subAgentId,
      externalSid: input.externalSid ?? existing?.externalSid ?? persisted?.externalSid ?? null,
      worktreePath: input.worktreePath ?? existing?.worktreePath ?? persisted?.worktreePath ?? null,
      originalPrompt: existing?.originalPrompt ?? persistedOriginalPrompt ?? input.originalPrompt,
      errorReason: input.errorReason,
      attempts: attemptsSoFar,
      interruptedAt: existing?.interruptedAt ?? now,
      lastInterruptedAt: now,
    };

    this.pendingSessions.set(input.conversationKey, record);
    this.sessionAttempts.set(input.conversationKey, attemptsSoFar);
    this.consecutiveProbeFailures = 0;

    this.recoveryRepo?.markWaitingNetwork({
      conversationKey: record.conversationKey,
      channel: record.channel,
      projectId: record.projectId,
      subAgentId: record.subAgentId,
      originalPrompt: record.originalPrompt,
      externalSid: record.externalSid,
      worktreePath: record.worktreePath,
      errorReason: record.errorReason,
      attempts: attemptsSoFar,
      maxRetries: this.maxRetries,
    });

    this.notifyFn?.({
      channel: input.channel,
      projectId: input.projectId,
      subAgentId: input.subAgentId,
      subtag: "网络恢复",
      tone: "amber",
      contentMd: `检测到网络中断（${input.errorReason}），恢复后将自动续跑（第 ${attemptsSoFar + 1}/${this.maxRetries} 次，保留原会话与代码进度）。`,
    });

    this.scheduleNextProbe();

    return {
      scheduled: true,
      exhausted: false,
      attempts: attemptsSoFar,
      maxRetries: this.maxRetries,
    };
  }

  /**
   * Executes a single connectivity probe immediately (useful both internally and in deterministic tests).
   * Returns `true` if connectivity was restored and pending sessions were dispatched.
   */
  public async runProbeOnce(): Promise<boolean> {
    if (this.stopped || this.pendingSessions.size === 0) {
      this.clearProbeTimer();
      return false;
    }
    if (this.probeInFlight) return false;
    this.probeInFlight = true;
    this.clearProbeTimer();

    try {
      let online = false;
      try {
        online = await this.probeFn();
      } catch {
        online = false;
      }

      if (this.stopped) return false;

      if (online) {
        this.consecutiveProbeFailures = 0;
        const toResume = Array.from(this.pendingSessions.values());
        this.pendingSessions.clear();

        for (const rec of toResume) {
          const nextAttempts = (this.sessionAttempts.get(rec.conversationKey) ?? rec.attempts) + 1;
          this.sessionAttempts.set(rec.conversationKey, nextAttempts);
          this.recoveryRepo?.markResuming(rec.conversationKey, nextAttempts);
          const dispatchedRecord: InterruptedSessionRecord = {
            ...rec,
            attempts: nextAttempts,
          };

          this.notifyFn?.({
            channel: rec.channel,
            projectId: rec.projectId,
            subAgentId: rec.subAgentId,
            subtag: "网络恢复",
            tone: "green",
            contentMd: `网络已恢复，已自动续跑（第 ${nextAttempts}/${this.maxRetries} 次，保留原会话与代码进度）。`,
          });

          const resumePrompt = buildNetworkResumePrompt(dispatchedRecord);
          if (this.resumeFn) {
            try {
              await this.resumeFn(dispatchedRecord, resumePrompt);
            } catch (err) {
              console.warn(`[annad] network recovery resume failed (${rec.conversationKey}):`, err);
            }
          }
        }
        if (this.restoredFn) {
          try {
            await this.restoredFn();
          } catch (err) {
            console.warn("[annad] onNetworkRestored hook failed:", err);
          }
        }
        return true;
      }

      this.consecutiveProbeFailures += 1;
      if (this.consecutiveProbeFailures >= this.maxProbeAttempts) {
        const dropped = Array.from(this.pendingSessions.values());
        this.pendingSessions.clear();
        for (const rec of dropped) {
          this.recoveryRepo?.markFailed(rec.conversationKey, "network_probe_exhausted");
          this.notifyFn?.({
            channel: rec.channel,
            projectId: rec.projectId,
            subAgentId: rec.subAgentId,
            subtag: "网络恢复",
            tone: "amber",
            contentMd: `网络持续未恢复（已完成 ${this.consecutiveProbeFailures} 次探测），已停止自动探测。当前会话与代码进度已保留，请待网络恢复后手动发送消息继续。`,
          });
          this.recoveryExhaustedFn?.(rec, "probe_exhausted");
        }
        return false;
      }

      return false;
    } finally {
      this.probeInFlight = false;
      if (
        !this.stopped &&
        this.pendingSessions.size > 0 &&
        this.consecutiveProbeFailures < this.maxProbeAttempts
      ) {
        this.scheduleNextProbe();
      }
    }
  }

  public stop(): void {
    this.stopped = true;
    this.clearProbeTimer();
    this.pendingSessions.clear();
    this.sessionAttempts.clear();
  }

  private scheduleNextProbe(): void {
    if (this.stopped || this.probeTimer || this.probeInFlight || this.pendingSessions.size === 0) {
      return;
    }
    const idx = Math.min(this.consecutiveProbeFailures, this.probeBackoffMs.length - 1);
    const delayMs = this.probeBackoffMs[idx] ?? 3_000;
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      void this.runProbeOnce();
    }, delayMs);
    this.probeTimer.unref?.();
  }

  private clearProbeTimer(): void {
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
  }
}
