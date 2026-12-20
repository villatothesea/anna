/**
 * Worker Execution Status Monitor & Structured Error Classifier.
 *
 * Absorbs Paseo's failure classification, reset-window hint extraction, and actionable
 * recovery-hint design, adapted to ANNA's two-tier (ANNA Global -> Project Worker) Auto-Wake
 * pipeline:
 *  - Classifies stderr, RPC errors, non-zero exit codes, and stream error replies into
 *    structured categories (`quota_exceeded`, `network_error`, `auth_error`,
 *    `model_unavailable`, `empty_turn_abort`, `process_error`).
 *  - Detects silent ACP/CLI "empty turn aborts" (0 tool calls, 0 text output, 0 diff,
 *    no checklist progress, no handoff) so they NEVER masquerade as normal `waiting`.
 *  - Produces concise truncated summaries + Paseo-style actionable recovery hints so ANNA
 *    can immediately intervene (switch CLI/model, re-dispatch, or report to user).
 */
import type { CliDriverId, WorkerErrorCategory } from "@anna/shared";
import type { AgentTurnResult } from "../harness/driver.interface.ts";
import { isNetworkErrorText } from "./network-recovery.ts";

export interface WorkerExecutionDiagnosis {
  category: WorkerErrorCategory;
  /** Optional structured error code (e.g. "400", "429", "401", "503", "SETTLE_TIMEOUT"). */
  code?: string | null;
  /** Concise Chinese label for UI & ANNA Auto-Wake. */
  label: string;
  /** Truncated human-readable error summary (<= 360 chars). */
  message: string;
  /** Paseo-style actionable recovery suggestion for ANNA / user. */
  recoveryHint: string;
  /** Optional parsed quota/rate-limit reset hint (e.g. "5m", "14:00 UTC"). */
  retryAfterHint?: string | null;
  /** True when the error can be recovered via retry / freshSession / fallback model. */
  recoverable: boolean;
  /** True when transient network auto-recovery may attempt in-place resume first. */
  retryableByNetworkRecovery: boolean;
}

export interface EvaluateWorkerTurnInput {
  result: Pick<AgentTurnResult, "text" | "exitCode" | "aborted">;
  /** Error-tagged logs captured via `onEvent({ type: "log", log: { tag: "err" } })` during this turn. */
  errorLogs?: readonly string[];
  /** Warn-tagged logs captured during this turn (useful context for empty-turn diagnostics). */
  warnLogs?: readonly string[];
  /** Number of tool/MCP calls observed in this turn. */
  toolCallCount: number;
  /** Git diff stats produced by this turn (0/0 for readonly or unchanged worktree). */
  diffAdd: number;
  diffDel: number;
  /** True if any checklist item was added or progressed during this turn. */
  checklistProgressed: boolean;
  /** True if `anna_submit_handoff` was invoked during this turn. */
  handoffSubmittedInTurn: boolean;
  /** Wall-clock duration of the turn in ms. */
  durationMs: number;
  cliDriver: CliDriverId;
  modelId?: string | null;
}

const MAX_ERROR_MESSAGE_LEN = 360;

/**
 * Category metadata & Paseo-style recovery hints.
 */
const CATEGORY_META: Record<
  WorkerErrorCategory,
  { label: string; recoveryHint: string; recoverable: boolean; retryableByNetworkRecovery: boolean }
> = {
  invalid_argument: {
    label: "请求异常 400",
    recoveryHint:
      "会话上下文或工具调用状态疑似损坏（INVALID_ARGUMENT / 400），建议携带 freshSession: true 重建干净会话并续跑未完成任务。",
    recoverable: true,
    retryableByNetworkRecovery: false,
  },
  quota_exceeded: {
    label: "额度受限",
    recoveryHint:
      "建议立即熔断当前受限账号/模型，切换兜底 CLI 或模型（或 fork 交接）续跑，或等待额度窗口重置后再试。",
    recoverable: true,
    retryableByNetworkRecovery: false,
  },
  settle_timeout: {
    label: "超时中断",
    recoveryHint:
      "回合取消或收尾超时，建议核查现场进展并续跑（必要时使用 freshSession: true）。",
    recoverable: true,
    retryableByNetworkRecovery: false,
  },
  network_error: {
    label: "网络断连 / 超时",
    recoveryHint: "上游网络连接异常或超时，请排查本地网络/代理连通性，或切换可用 CLI/节点重派。",
    recoverable: true,
    retryableByNetworkRecovery: true,
  },
  auth_error: {
    label: "鉴权失效",
    recoveryHint: "请检查该 CLI 账号登录态或 API Key 凭证是否过期，或切换已鉴权的 CLI 重新派发。",
    recoverable: false,
    retryableByNetworkRecovery: false,
  },
  model_unavailable: {
    label: "模型不可用",
    recoveryHint: "当前配置的模型不存在或无权访问，建议切换为该 CLI 支持的可用模型后重派。",
    recoverable: false,
    retryableByNetworkRecovery: false,
  },
  empty_turn_abort: {
    label: "空转中断",
    recoveryHint:
      "子代理回合秒退且无任何工具调用或产出，疑似上游限流/静默断连/模型无响应；建议排查额度与网络，或切换 CLI/模型重派。",
    recoverable: true,
    retryableByNetworkRecovery: false,
  },
  process_error: {
    label: "执行异常",
    recoveryHint: "子代理 CLI 进程非正常退出，请查看原始日志排查报错原因，或切换 CLI/模型重新派发。",
    recoverable: true,
    retryableByNetworkRecovery: false,
  },
};

/** Cancel settle timeout pattern (explicit user cancel did not settle within cancelSettleTimeoutMs). */
const SETTLE_TIMEOUT_PATTERNS: readonly RegExp[] = [
  /cancel\s+settle\s+timeout/i,
];

/** Invalid argument / HTTP 400 / broken tool-call conversation state patterns. */
const INVALID_ARGUMENT_PATTERNS: readonly RegExp[] = [
  /\bINVALID_ARGUMENT\b/i,
  /\bcode\s*[:=]?\s*400\b/i,
  /\b(?:http|status|api\s+error)[:\s]*400\b/i,
  /\b400\s+bad\s+request\b/i,
  /\binvalid_request_error\b/i,
  /\b(?:tool_use|tool_result|function_call|function_response)\b[^\n]{0,100}\b(?:mismatch|without|missing|invalid|unexpected|must\s+follow|must\s+match|corrupt)/i,
  /\bmalformed\s+(?:request|function\s+call|tool\s+call)\b/i,
  /\bcontext\s+(?:length|window)\s+exceeded\b/i,
];

/**
 * Quota / rate-limit / billing patterns.
 * Checked BEFORE `auth_error` so `403 Quota Exceeded` / `403 plan/billing` classifies as `quota_exceeded`.
 */
const QUOTA_ERROR_PATTERNS: readonly RegExp[] = [
  /\b429\b(?:\s+too\s+many\s+requests)?/i,
  /\btoo\s+many\s+requests\b/i,
  /\brate[\s_-]*limit(?:ed|ing|\s+exceeded|\s+reached)?\b/i,
  /\bquota[\s_-]*exceeded\b/i,
  /\binsufficient[\s_-]*quota\b/i,
  /\bexceeded\s+(?:your\s+)?(?:current\s+)?quota\b/i,
  /\busage\s+limit(?:\s+reached|\s+exceeded)?\b/i,
  /\bdaily\s+limit(?:\s+reached|\s+exceeded)?\b/i,
  /\bspending\s+limit(?:\s+reached|\s+exceeded)?\b/i,
  /\bcredit\s+balance\s+is\s+too\s+low\b/i,
  /\binsufficient\s+credits?\b/i,
  /\bout\s+of\s+credits?\b/i,
  /\bbilling\s+(?:hard\s+limit|limit|quota|error|required|disabled)\b/i,
  /\bplan\s+limit\b/i,
  /\bresource[_\s-]*exhausted\b/i,
  /额度(?:不足|用尽|已用完|超限)/,
  /配额(?:不足|用尽|超限)/,
  /请求过于频繁|触发限流/,
];

/** Auth / login / API key patterns. */
const AUTH_ERROR_PATTERNS: readonly RegExp[] = [
  /\b401\b(?:\s+unauthorized)?/i,
  /\b403\b\s+(?:forbidden|unauthorized|access\s+denied)/i,
  /\bunauthorized\b/i,
  /\binvalid[\s_-]*api[\s_-]*key\b/i,
  /\bincorrect\s+api\s+key\b/i,
  /\bmissing\s+api\s+key\b/i,
  /\bapi\s+key\s+(?:not\s+found|is\s+invalid|expired|revoked)\b/i,
  /\bauthentication\s+(?:failed|error|required)\b/i,
  /\bauth(?:entication)?\s+(?:expired|invalid)\b/i,
  /\bnot\s+(?:authenticated|logged\s+in)\b/i,
  /\blogin\s+required\b/i,
  /\bplease\s+(?:log\s*in|sign\s+in)\b/i,
  /\b(?:token|session|credentials?)\s+(?:expired|invalid|revoked)\b/i,
  /\bunauthenticated\b/i,
  /鉴权失败|认证失败|未登录|登录已过期|凭证无效/,
];

/** Model unavailable / unsupported patterns. */
const MODEL_UNAVAILABLE_PATTERNS: readonly RegExp[] = [
  /\bmodel[_\s-]*not[_\s-]*found\b/i,
  /\bunsupported\s+model\b/i,
  /\binvalid\s+model(?:\s+id|\s+name)?\b/i,
  /\bunknown\s+model\b/i,
  /\bmodel\b[^\n]{0,80}\b(?:does\s+not\s+exist|is\s+not\s+(?:available|supported|found)|has\s+been\s+deprecated)\b/i,
  /\bno\s+access\s+to\s+model\b/i,
  /\bnot\s+found:\s*models?\//i,
  /模型(?:不可用|不存在|不支持|无权访问)/,
];

/** Extra network / timeout / 5xx patterns complementing `isNetworkErrorText`. */
const EXTRA_NETWORK_ERROR_PATTERNS: readonly RegExp[] = [
  /\bECONNREFUSED\b/i,
  /\bERR_CONNECTION_(?:REFUSED|RESET|TIMED_OUT|CLOSED)\b/i,
  /\brequest\s+timed?\s*out\b/i,
  /\bconnection\s+timed?\s*out\b/i,
  /\boperation\s+timed?\s*out\b/i,
  /\b(?:http\s+|status\s+|code\s+)?(?:500|502|503|504)\b/i,
  /\b(?:internal\s+server\s+error|bad\s+gateway|service\s+unavailable|gateway\s+timeout)\b/i,
  /\bDEADLINE_EXCEEDED\b/i,
  /\bssl\b[^\n]{0,40}\b(?:error|handshake|timeout)\b/i,
  /网络(?:异常|中断|超时|连接失败)/,
];

/** Paseo-inspired reset-window extraction from quota / rate-limit errors. */
const RETRY_AFTER_RE =
  /(?:resets?\s+(?:at|in)\s+([^.,;\n]{2,40})|resets?\s+([0-9]{1,2}(?::[0-9]{2})?\s*(?:am|pm|utc|cst|gmt)?[^.,;\n]{0,24})|try\s+again\s+(?:in|after)\s+([^.,;\n]{2,32})|retry[\s-]+after[:\s]+([^.,;\n]{2,24}))/i;

function extractErrorCode(category: WorkerErrorCategory, rawMessage: string): string | null {
  if (category === "settle_timeout") return "SETTLE_TIMEOUT";
  if (category === "invalid_argument") {
    if (/\b400\b/.test(rawMessage)) return "400";
    if (/\bINVALID_ARGUMENT\b/i.test(rawMessage)) return "INVALID_ARGUMENT";
    return "400";
  }
  if (category === "quota_exceeded") {
    if (/\b429\b/.test(rawMessage)) return "429";
    return "QUOTA";
  }
  if (category === "auth_error") {
    if (/\b401\b/.test(rawMessage)) return "401";
    if (/\b403\b/.test(rawMessage)) return "403";
    return "AUTH";
  }
  if (category === "network_error") {
    const http5xx = rawMessage.match(/\b(500|502|503|504)\b/);
    if (http5xx?.[1]) return http5xx[1];
    const netCode = rawMessage.match(
      /\b(ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EPIPE|DEADLINE_EXCEEDED)\b/i,
    );
    if (netCode?.[1]) return netCode[1].toUpperCase();
  }
  return null;
}

export function truncateWorkerErrorMessage(raw: string, maxLen = MAX_ERROR_MESSAGE_LEN): string {
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > maxLen ? `${compact.slice(0, maxLen).trimEnd()}…` : compact;
}

export function extractRetryAfterHint(text: string): string | null {
  const m = text.match(RETRY_AFTER_RE);
  if (!m) return null;
  const captured = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").trim();
  return captured ? captured.slice(0, 48) : null;
}

export function getWorkerErrorMeta(category: WorkerErrorCategory): {
  label: string;
  recoveryHint: string;
  recoverable: boolean;
  retryableByNetworkRecovery: boolean;
} {
  return CATEGORY_META[category];
}

/**
 * Returns true when a Worker execution diagnosis qualifies for a single silent in-place auto-retry
 * on the same worktree & round card (no `failed` state, no alert, no duplicate card).
 * Strictly limited to sporadic recoverable process crashes (`process_error` / `settle_timeout`),
 * never blindly retrying quota/auth/model/400/empty-turn/network errors.
 */
export function isSilentCrashAutoRetryEligible(diagnosis: WorkerExecutionDiagnosis): boolean {
  if (!diagnosis.recoverable) return false;
  return diagnosis.category === "process_error" || diagnosis.category === "settle_timeout";
}

function isShortPureErrorReply(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 520) return false;
  if (trimmed.includes("```") || /^#{1,6}\s/m.test(trimmed)) return false;
  const nonEmptyLines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  return nonEmptyLines.length <= 6;
}

/**
 * Strict raw protocol crash signature whitelist for `exitCode === 0` assistant text fallback.
 * ONLY matches bare SDK protocol crash lines (e.g. `INVALID_ARGUMENT (code 400)`) or raw JSON
 * error envelopes (`{"error":{...}}`) — NEVER guesses errors from prose/markdown symbols like
 * `⚠`, `❌`, `Error:`, or `HTTP 429` in normal technical replies.
 */
const RAW_PROTOCOL_CRASH_LINE_RE =
  /^(?:INVALID_ARGUMENT|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|UNAUTHENTICATED|PERMISSION_DENIED)\s*\(code\s+\d{3}\)\s*$/i;
const RAW_JSON_ERROR_ENVELOPE_RE = /^\{\s*"error"\s*:\s*\{/;

/**
 * Extracts a trailing bare protocol crash line (or raw JSON error envelope) from a reply outside
 * fenced code blocks. Returns `null` for all normal prose, summaries, markdown warnings, or code.
 */
export function extractTrailingUnrecoveredError(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  // Never match inside or ending with a fenced code block.
  const fenceMatches = trimmed.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 === 1) return null;
  if (RAW_JSON_ERROR_ENVELOPE_RE.test(trimmed)) {
    return trimmed.slice(0, 420);
  }
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim());
  const nonEmpty = lines.filter(Boolean);
  if (nonEmpty.length === 0) return null;
  const lastLine = nonEmpty[nonEmpty.length - 1]!;
  if (lastLine.startsWith("```") || lastLine.length > 420) return null;
  if (RAW_PROTOCOL_CRASH_LINE_RE.test(lastLine) || RAW_JSON_ERROR_ENVELOPE_RE.test(lastLine)) {
    return lastLine;
  }
  return null;
}

function buildDiagnosis(
  category: WorkerErrorCategory,
  rawMessage: string,
  overrides?: { code?: string | null; recoverable?: boolean; retryableByNetworkRecovery?: boolean },
): WorkerExecutionDiagnosis {
  const meta = CATEGORY_META[category];
  const message = truncateWorkerErrorMessage(rawMessage) || meta.label;
  const code = overrides?.code !== undefined ? overrides.code : extractErrorCode(category, rawMessage);
  const retryAfterHint = category === "quota_exceeded" ? extractRetryAfterHint(rawMessage) : null;
  const recoveryHint =
    retryAfterHint && category === "quota_exceeded"
      ? `限流/额度提示重置窗口：${retryAfterHint}。${meta.recoveryHint}`
      : meta.recoveryHint;
  return {
    category,
    ...(code ? { code } : {}),
    label: meta.label,
    message,
    recoveryHint,
    ...(retryAfterHint ? { retryAfterHint } : {}),
    recoverable: overrides?.recoverable ?? meta.recoverable,
    retryableByNetworkRecovery:
      overrides?.retryableByNetworkRecovery ?? meta.retryableByNetworkRecovery,
  };
}

/**
 * Classifies an error string (stderr / RPC error / failure text) into a structured
 * `WorkerExecutionDiagnosis`. Returns `null` if no known failure signature matches.
 */
export function classifyWorkerErrorText(text: string): WorkerExecutionDiagnosis | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (SETTLE_TIMEOUT_PATTERNS.some((re) => re.test(trimmed))) {
    return buildDiagnosis("settle_timeout", trimmed);
  }
  if (QUOTA_ERROR_PATTERNS.some((re) => re.test(trimmed))) {
    return buildDiagnosis("quota_exceeded", trimmed);
  }
  if (MODEL_UNAVAILABLE_PATTERNS.some((re) => re.test(trimmed))) {
    return buildDiagnosis("model_unavailable", trimmed);
  }
  if (AUTH_ERROR_PATTERNS.some((re) => re.test(trimmed))) {
    return buildDiagnosis("auth_error", trimmed);
  }
  if (INVALID_ARGUMENT_PATTERNS.some((re) => re.test(trimmed))) {
    return buildDiagnosis("invalid_argument", trimmed);
  }
  if (isNetworkErrorText(trimmed) || EXTRA_NETWORK_ERROR_PATTERNS.some((re) => re.test(trimmed))) {
    return buildDiagnosis("network_error", trimmed);
  }
  return null;
}

/**
 * Classifies a thrown Error / unknown exception from a Worker turn.
 * Always returns a `WorkerExecutionDiagnosis` (falls back to `process_error`).
 */
export function classifyThrownWorkerError(err: unknown): WorkerExecutionDiagnosis {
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
        const obj = errWithCode.cause as { message?: unknown; code?: unknown };
        if (typeof obj.message === "string" && obj.message) parts.push(obj.message);
        if (typeof obj.code === "string" && obj.code) parts.push(obj.code);
      }
    }
  } else if (typeof err === "string") {
    parts.push(err);
  } else if (err && typeof err === "object") {
    const obj = err as { message?: unknown; code?: unknown };
    if (typeof obj.message === "string") parts.push(obj.message);
    if (typeof obj.code === "string") parts.push(obj.code);
  }

  const combined = parts.filter(Boolean).join(" | ").trim() || String(err);
  return classifyWorkerErrorText(combined) ?? buildDiagnosis("process_error", combined);
}

/**
 * Evaluates explicit execution errors from a completed (non-aborted) Worker turn result
 * and its captured `err` / `warn` logs — BEFORE diff/empty-turn/review_implicit checks.
 */
export function evaluateWorkerTurnError(input: {
  result: Pick<AgentTurnResult, "text" | "exitCode" | "aborted" | "streamError">;
  errorLogs?: readonly string[];
  warnLogs?: readonly string[];
  hasEffectiveWork?: boolean;
  handoffSubmittedInTurn?: boolean;
}): WorkerExecutionDiagnosis | null {
  if (input.result.aborted) return null;

  const text = (input.result.text ?? "").trim();
  const streamError = (input.result.streamError ?? "").trim();
  const cleanedErrorLogs = (input.errorLogs ?? []).map((s) => s.trim()).filter(Boolean);
  // Exclude ordinary agent tool failures (`tool failed: ...`), which the agent can self-fix in-turn.
  const fatalErrorLogs = cleanedErrorLogs.filter((s) => !/^tool failed:/i.test(s));
  const errLogJoined = cleanedErrorLogs.join(" | ");
  const fatalErrLogJoined = fatalErrorLogs.join(" | ");

  // 1. Non-zero exit code is ALWAYS an execution failure.
  //    Prioritize streamError & fatal error logs so earlier normal narration never masks the real cause.
  if (input.result.exitCode !== 0) {
    const primaryErr = [streamError, fatalErrLogJoined].filter(Boolean).join(" | ");
    if (primaryErr) {
      return classifyWorkerErrorText(primaryErr) ?? buildDiagnosis("process_error", primaryErr);
    }
    const combined = [text, errLogJoined].filter(Boolean).join(" | ");
    return (
      classifyWorkerErrorText(combined) ??
      buildDiagnosis(
        "process_error",
        combined || `CLI 进程异常退出（exitCode=${input.result.exitCode}）`,
      )
    );
  }

  // 2. Explicit driver/stream error captured even when exitCode is 0.
  if (streamError) {
    return classifyWorkerErrorText(streamError) ?? buildDiagnosis("process_error", streamError);
  }

  // 3. Exit code 0, but stderr / stream `err` logs captured an unrecovered upstream fatal error
  //    (e.g. INVALID_ARGUMENT 400, 429 quota, 401 auth, 5xx) — NEVER swallow even after earlier tool calls
  //    unless the worker formally recovered and submitted handoff.
  if (fatalErrLogJoined && !input.handoffSubmittedInTurn) {
    const fromLog = classifyWorkerErrorText(fatalErrLogJoined);
    if (fromLog) {
      const trailingFromText = extractTrailingUnrecoveredError(text);
      const displayMsg =
        trailingFromText || (text && isShortPureErrorReply(text) ? text : fatalErrLogJoined);
      return buildDiagnosis(fromLog.category, displayMsg);
    }
  }

  // 4. Exit code 0 with no streamError and no fatal stderr log:
  //    NEVER guess errors from normal assistant prose/markdown (`⚠`, `❌`, `Error:`, `HTTP 429`).
  //    Only catch bare SDK protocol crash lines (e.g. `INVALID_ARGUMENT (code 400)`) or raw JSON error envelopes.
  if (text && !input.handoffSubmittedInTurn) {
    const trailingErr = extractTrailingUnrecoveredError(text);
    if (trailingErr) {
      const fromTail = classifyWorkerErrorText(trailingErr);
      if (fromTail) {
        return fromTail;
      }
      return buildDiagnosis("process_error", trailingErr);
    }
  }

  return null;
}

/**
 * Detects silent ACP/CLI "empty turn abort":
 * Turn exited with code 0 (not aborted), yet produced 0 effective text, 0 tool calls,
 * 0 file diffs, 0 checklist progression, and no handoff submission.
 */
export function evaluateEmptyTurnAbort(
  input: EvaluateWorkerTurnInput,
): WorkerExecutionDiagnosis | null {
  if (input.result.aborted || input.result.exitCode !== 0) return null;

  const trimmedText = (input.result.text ?? "").trim();
  const hasDiff = input.diffAdd + input.diffDel > 0;
  if (
    trimmedText.length > 0 ||
    input.toolCallCount > 0 ||
    hasDiff ||
    input.checklistProgressed ||
    input.handoffSubmittedInTurn
  ) {
    return null;
  }

  // Check if warn/error logs actually give us a more specific error classification first.
  const diagLogText = [...(input.errorLogs ?? []), ...(input.warnLogs ?? [])]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" | ");
  if (diagLogText) {
    const specific = classifyWorkerErrorText(diagLogText);
    if (specific) return specific;
  }

  const sec = Math.max(0.1, input.durationMs / 1000).toFixed(1);
  const modelPart = input.modelId ? `/${input.modelId}` : "";
  const extraHint = diagLogText ? `（日志摘录：${truncateWorkerErrorMessage(diagLogText, 140)}）` : "";
  const message = `${input.cliDriver}${modelPart} 回合在 ${sec}s 内结束，但产生 0 文本输出、0 工具调用、0 文件改动且未推进任务清单或提交 handoff${extraHint}`;

  return buildDiagnosis("empty_turn_abort", message);
}
