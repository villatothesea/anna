/**
 * Single source of truth for Auto-Wake message visibility, collapse/expand classification,
 * legacy `[NOTIFY_USER]` cleanup, and closed-loop `[FINAL_DELIVERY]` auto-expansion.
 *
 * Zero runtime dependencies so Daemon, Desktop (`nsh`), and Mobile (`vite`) import the exact
 * same implementation.
 */

export type MessageVisibility = "visible" | "collapsed" | "background";

export interface ExplicitUserNotificationResult {
  matched: boolean;
  /** Cleaned user-facing text with the marker stripped. */
  text: string;
}

const NEGATED_MARKER_CONTEXT_RE =
  /(?:无需|不需要|不用|未加|不加|不要|避免|勿加|回复开头加|without|skip|no need(?: to)?|do not|don't)/i;

function makeTagMatchers(tagAlternation: string): {
  leading: RegExp;
  lineStart: RegExp;
  inlineAfterSentence: RegExp;
} {
  return {
    leading: new RegExp(
      `^[\\s\\uFEFF\\u200B-\\u200D]*(?:((?:>\\s*)+|#{1,6}[ \\t]+|[-*][ \\t]+))?(?:(\\*\\*|__|[*_\`])\\[(?:${tagAlternation})\\]\\2|\\[(?:${tagAlternation})\\])(?:[ \\t]*[:：\\-—])?[ \\t]*(\\r?\\n)?`,
      "i",
    ),
    lineStart: new RegExp(
      `^[ \\t\\uFEFF\\u200B-\\u200D]*(?:((?:>\\s*)+|#{1,6}[ \\t]+|[-*][ \\t]+))?(?:(\\*\\*|__|[*_\`])\\[(?:${tagAlternation})\\]\\2|\\[(?:${tagAlternation})\\])(?:[ \\t]*[:：\\-—])?[ \\t]*`,
      "i",
    ),
    inlineAfterSentence: new RegExp(
      `([。！？.!?:：）)])[ \\t\\uFEFF\\u200B-\\u200D]*(?:(\\*\\*|__|[*_])\\[(?:${tagAlternation})\\]\\2|\\[(?:${tagAlternation})\\])(?:[ \\t]*[:：\\-—])?[ \\t]*`,
      "i",
    ),
  };
}

const NOTIFY_MATCHERS = makeTagMatchers("NOTIFY_USER|ESCALATE");
const FINAL_DELIVERY_MATCHERS = makeTagMatchers("FINAL_DELIVERY|DELIVERY_REPORT");

function stripLeadingMarker(
  segment: string,
  leadingRe: RegExp,
): { matched: boolean; text: string } {
  const m = segment.match(leadingRe);
  if (!m) return { matched: false, text: segment };
  const structuralPrefix = m[1] ?? "";
  const consumedNewline = Boolean(m[3]);
  const rest = segment.slice(m[0].length);
  const combined =
    !consumedNewline && structuralPrefix && rest.trim().length > 0
      ? `${structuralPrefix}${rest.trimStart()}`
      : rest;
  return { matched: true, text: combined.trim() };
}

function extractTaggedMarker(
  rawText: string,
  matchers: ReturnType<typeof makeTagMatchers>,
  opts?: { segments?: ReadonlyArray<string> | null },
): ExplicitUserNotificationResult {
  const text = rawText ?? "";

  const segments = opts?.segments;
  if (Array.isArray(segments) && segments.length > 0) {
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i] ?? "";
      if (!seg.trim()) continue;
      const stripped = stripLeadingMarker(seg, matchers.leading);
      if (stripped.matched) {
        const tailParts = [stripped.text, ...segments.slice(i + 1).map((s) => s.trim())].filter(
          (part) => part.length > 0,
        );
        const joined = tailParts.join("\n\n").trim();
        if (joined.length > 0) {
          return { matched: true, text: joined };
        }
        const headParts = segments
          .slice(0, i)
          .map((s) => s.trim())
          .filter((part) => part.length > 0);
        return { matched: true, text: headParts.join("\n\n").trim() || text.trim() };
      }
    }
  }

  const leading = stripLeadingMarker(text, matchers.leading);
  if (leading.matched) {
    return { matched: true, text: leading.text || text.trim() };
  }

  const lines = text.split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(matchers.lineStart);
    if (!m) continue;
    const structuralPrefix = m[1] ?? "";
    const restOfLine = line.slice(m[0].length);
    const firstAfterLine =
      structuralPrefix && restOfLine.trim().length > 0
        ? `${structuralPrefix}${restOfLine.trimStart()}`
        : restOfLine;
    const afterText = [firstAfterLine, ...lines.slice(i + 1)].join("\n").trim();
    if (afterText.length > 0) {
      return { matched: true, text: afterText };
    }
    const beforeText = lines.slice(0, i).join("\n").trim();
    return { matched: true, text: beforeText || text.trim() };
  }

  inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = matchers.inlineAfterSentence.exec(line);
    if (!m || m.index === undefined) continue;
    const beforeInLine = line.slice(0, m.index + 1);
    if (NEGATED_MARKER_CONTEXT_RE.test(beforeInLine.slice(-28))) {
      continue;
    }
    const restOfLine = line.slice(m.index + m[0].length);
    const afterText = [restOfLine, ...lines.slice(i + 1)].join("\n").trim();
    if (afterText.length > 0) {
      return { matched: true, text: afterText };
    }
  }

  return { matched: false, text };
}

/**
 * Detects and strips legacy `[NOTIFY_USER]` / `[ESCALATE]` directives in ANNA assistant replies.
 */
export function extractExplicitUserNotification(
  rawText: string,
  opts?: { segments?: ReadonlyArray<string> | null },
): ExplicitUserNotificationResult {
  return extractTaggedMarker(rawText, NOTIFY_MATCHERS, opts);
}

/**
 * Detects and strips `[FINAL_DELIVERY]` (or `[DELIVERY_REPORT]`) markers in ANNA Auto-Wake
 * replies signifying that an entire closed-loop pipeline has finished and the user-facing
 * summary must expand as a full bubble instead of collapsing to a 28px single-line bar.
 */
export function extractFinalDeliveryMarker(
  rawText: string,
  opts?: { segments?: ReadonlyArray<string> | null },
): ExplicitUserNotificationResult {
  return extractTaggedMarker(rawText, FINAL_DELIVERY_MATCHERS, opts);
}

export interface ResolvedAutoWakeDisplay {
  text: string;
  visibility?: MessageVisibility;
  autoWakeEscalated: boolean;
  autoWakeFinalDelivery: boolean;
  backgroundAutoWake: boolean;
  silent: boolean;
}

/**
 * Shared client-side mapper (Desktop + Mobile) for resolving an incoming ANNA/system message's
 * cleaned body, visibility, escalation, and final-delivery expansion flags.
 */
export function resolveAutoWakeMessageDisplay(input: {
  kind: string;
  rawText: string;
  meta?: Record<string, unknown> | null;
}): ResolvedAutoWakeDisplay {
  const meta = input.meta && typeof input.meta === "object" ? input.meta : null;
  let cleanedText = input.rawText;
  let explicitNotifyMatched = false;
  let finalDeliveryMatched = false;

  if (input.kind === "anna") {
    const finalDelivery = extractFinalDeliveryMarker(cleanedText);
    if (finalDelivery.matched) {
      finalDeliveryMatched = true;
      cleanedText = finalDelivery.text;
    }
    const explicitNotify = extractExplicitUserNotification(cleanedText);
    if (explicitNotify.matched) {
      explicitNotifyMatched = true;
      cleanedText = explicitNotify.text;
    }
  }

  const autoWakeFinalDelivery = meta?.autoWakeFinalDelivery === true || finalDeliveryMatched;
  const autoWakeEscalated =
    meta?.autoWakeEscalated === true || autoWakeFinalDelivery || explicitNotifyMatched;
  const visibility: MessageVisibility | undefined = autoWakeEscalated
    ? "visible"
    : meta?.visibility === "collapsed" ||
        meta?.visibility === "background" ||
        meta?.visibility === "visible"
      ? meta.visibility
      : undefined;

  const suppressBackgroundFlags = autoWakeEscalated || visibility === "collapsed" || visibility === "visible";

  return {
    text: cleanedText,
    ...(visibility ? { visibility } : {}),
    autoWakeEscalated,
    autoWakeFinalDelivery,
    backgroundAutoWake: !suppressBackgroundFlags && meta?.backgroundAutoWake === true,
    silent: !suppressBackgroundFlags && meta?.silent === true,
  };
}

/**
 * Returns true when an ANNA Auto-Wake message should be rendered as a compact (~28px) single-line
 * collapsible bar in the main chat stream (default visible, collapsed, click to expand full reply).
 */
export function isCollapsedAutoWakeMessage(input: {
  senderKind?: string | null;
  kind?: string | null;
  decisionId?: string | null;
  visibility?: MessageVisibility | string | null;
  autoWakeEscalated?: boolean | null;
  autoWakeFinalDelivery?: boolean | null;
  meta?: Record<string, unknown> | null;
}): boolean {
  if (input.senderKind === "decision" || input.kind === "decision" || Boolean(input.decisionId)) {
    return false;
  }
  const meta = input.meta && typeof input.meta === "object" ? input.meta : null;
  if (
    input.autoWakeEscalated === true ||
    input.autoWakeFinalDelivery === true ||
    input.visibility === "visible" ||
    meta?.autoWakeEscalated === true ||
    meta?.autoWakeFinalDelivery === true ||
    meta?.visibility === "visible"
  ) {
    return false;
  }
  return input.visibility === "collapsed" || meta?.visibility === "collapsed";
}

/**
 * Single source of truth for identifying background/silent Auto-Wake messages that should be
 * persisted in SQLite & audit logs but filtered out of the main chat stream by default.
 */
export function isBackgroundAutoWakeMessage(input: {
  senderKind?: string | null;
  kind?: string | null;
  decisionId?: string | null;
  visibility?: MessageVisibility | string | null;
  backgroundAutoWake?: boolean | null;
  silent?: boolean | null;
  autoWakeEscalated?: boolean | null;
  autoWakeFinalDelivery?: boolean | null;
  meta?: Record<string, unknown> | null;
}): boolean {
  if (input.senderKind === "decision" || input.kind === "decision" || Boolean(input.decisionId)) {
    return false;
  }
  const meta = input.meta && typeof input.meta === "object" ? input.meta : null;
  if (
    input.autoWakeEscalated === true ||
    input.autoWakeFinalDelivery === true ||
    input.visibility === "visible" ||
    input.visibility === "collapsed" ||
    meta?.autoWakeEscalated === true ||
    meta?.autoWakeFinalDelivery === true ||
    meta?.visibility === "visible" ||
    meta?.visibility === "collapsed"
  ) {
    return false;
  }
  if (
    input.visibility === "background" ||
    input.backgroundAutoWake === true ||
    input.silent === true
  ) {
    return true;
  }
  if (meta) {
    if (
      meta.visibility === "background" ||
      meta.backgroundAutoWake === true ||
      meta.silent === true
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns whether a message should be displayed in the main chat stream.
 * Background Auto-Wake messages are hidden by default and only revealed when `showProcessInChat`
 * (process/debug visibility) is explicitly enabled.
 */
export function shouldShowMessageInMainChat(
  input: Parameters<typeof isBackgroundAutoWakeMessage>[0],
  opts?: { showProcessInChat?: boolean },
): boolean {
  if (opts?.showProcessInChat === true) return true;
  return !isBackgroundAutoWakeMessage(input);
}

export interface AutoWakeTraceStepLike {
  kind: string;
  status?: string;
  toolName?: string;
  title?: string;
  args?: string;
  result?: string;
}

export type AutoWakeUserFacingReason =
  | "image_or_file_link"
  | "deliverable"
  | "question_or_confirm";

export type AutoWakeExpandReason =
  | "anomaly"
  | "decision"
  | "release_failed"
  | "explicit_marker"
  | "stopped_waiting_user"
  | "interrupted_with_progress"
  | AutoWakeUserFacingReason;

const CONTINUATION_DISPATCH_TOOL_RE =
  /\banna_(?:spawn_worker|spawn_subagent|send_to_worker|send_to_subagent)\b/i;
const CONTROL_WORKER_TOOL_RE = /\banna_control_worker\b/i;
const CONTROL_WORKER_CONTINUE_ACTION_RE = /(?:"action"\s*:\s*"(?:resume|retry|fork)"|\b(?:resume|retry|fork)\b)/i;
const MANAGE_ARENA_TOOL_RE = /\banna_manage_arena\b/i;
const MANAGE_ARENA_CONTINUE_ACTION_RE = /(?:"action"\s*:\s*"fanout"|\bfanout\b)/i;

const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\([^)\s]+[^)]*\)/;
const MARKDOWN_LOCAL_FILE_LINK_RE =
  /\[[^\]]+\]\((?:file:\/\/\/|[a-zA-Z]:[\\/]|\/(?:(?:api\/)?uploads\/|[^\s)]+\.[a-zA-Z0-9]{1,8}))[^)]*\)/i;
const FILE_URI_RE = /file:\/\/\/[^\s)>\]]+/i;
const LOCAL_UPLOAD_PREVIEW_RE =
  /(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)?\/(?:api\/)?uploads\/[^\s)"'<>]+/i;
const STANDALONE_LOCAL_ARTIFACT_PATH_RE =
  /(?:[a-zA-Z]:[\\/]|\/(?:Users|home|tmp|var|opt|mnt)\/|(?:\.\.?[\\/]))[^\s`"'<>|*?,，。；;）)\]]+\.(?:png|jpe?g|webp|gif|bmp|svg|pdf|mp4|webm|html?)\b/i;

const DELIVERABLE_TEXT_REF_RE =
  /(?:已发布[^\n。；;]{0,16}交付物|交付物[：:\s#「【[]|\bdeliverable\s*[:#]|已推送[^\n。；;]{0,16}画板|已(?:生成|产出|保存|输出)[^\n。；;]{0,20}(?:图片|截图|海报|封面|预览图|效果图|图表|画板|报告|SVG|PDF|视频))/i;

const ASCII_SENTENCE_QUESTION_RE = /[^\s(（[【]\?(?=$|[\s)"'”’】）,.!！])/;
const USER_CONFIRM_PHRASE_ZH_RE =
  /(?:请确认|需要你确认|等你确认|待你确认|烦请确认|确认一下|要不要|是否需要|是否继续|是否合入|是否发版|是否发布|是否采用|是否保留|是否切换|你倾向|你觉得|你看(?:行不行|可以吗|如何|怎么样)|选哪个|选哪一个|请拍板|等你拍板|请指示|请回复|等待你的|等你回复)/;
const USER_CONFIRM_PHRASE_EN_RE =
  /\b(?:please confirm|let me know|would you like|do you want|should i|shall i|which option|waiting for your)\b/i;

function stripFencedCodeBlocks(text: string): string {
  return (text ?? "").replace(/```[\s\S]*?```/g, " ");
}

function stripCodeAndUrlsForQuestionDetection(text: string): string {
  return stripFencedCodeBlocks(text)
    .replace(/`[^`\r\n]*`/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\b(?:https?|file):\/\/[^\s<>)\]]+/gi, " ");
}

/**
 * Returns true when an Auto-Wake turn invoked a tool that dispatches rework, continuation,
 * or a new Worker/Arena task in the background.
 */
export function detectAutoWakeContinuationDispatch(
  traceSteps: ReadonlyArray<AutoWakeTraceStepLike>,
): boolean {
  for (const step of traceSteps) {
    if (step.kind !== "tool" || step.status === "error") continue;
    const name = step.toolName ?? step.title ?? "";
    if (CONTINUATION_DISPATCH_TOOL_RE.test(name)) return true;
    if (
      CONTROL_WORKER_TOOL_RE.test(name) &&
      typeof step.args === "string" &&
      CONTROL_WORKER_CONTINUE_ACTION_RE.test(step.args)
    ) {
      return true;
    }
    if (
      MANAGE_ARENA_TOOL_RE.test(name) &&
      typeof step.args === "string" &&
      MANAGE_ARENA_CONTINUE_ACTION_RE.test(step.args)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Detects whether an Auto-Wake reply contains user-facing content that must expand as a full
 * bubble regardless of whether background Workers are still running:
 * - local images / file links / artifact paths
 * - published deliverables / scratchpad diagrams / release settlement
 * - direct questions or confirmation prompts addressed to the user
 */
export function detectAutoWakeUserFacingContent(
  replyText: string,
  traceSteps: ReadonlyArray<AutoWakeTraceStepLike> = [],
): { matched: boolean; reasons: AutoWakeUserFacingReason[] } {
  const reasons: AutoWakeUserFacingReason[] = [];
  const withoutFences = stripFencedCodeBlocks(replyText);

  if (
    MARKDOWN_IMAGE_RE.test(withoutFences) ||
    MARKDOWN_LOCAL_FILE_LINK_RE.test(withoutFences) ||
    FILE_URI_RE.test(withoutFences) ||
    LOCAL_UPLOAD_PREVIEW_RE.test(withoutFences) ||
    STANDALONE_LOCAL_ARTIFACT_PATH_RE.test(withoutFences)
  ) {
    reasons.push("image_or_file_link");
  }

  const publishedDeliverableOrReleaseTool = traceSteps.some((step) => {
    if (step.kind !== "tool" || step.status === "error") return false;
    const name = step.toolName ?? step.title ?? "";
    if (/\banna_push_scratchpad\b/i.test(name)) return true;
    if (/\banna_manage_deliverables\b/i.test(name)) {
      return typeof step.args !== "string" || /\bpublish\b/i.test(step.args);
    }
    if (/\banna_manage_release\b/i.test(name)) {
      const argsStr = typeof step.args === "string" ? step.args : "";
      const resStr = typeof step.result === "string" ? step.result : "";
      return (
        /\b(?:confirm|publish|create_release|record)\b/i.test(argsStr) &&
        !/"ok"\s*:\s*false|"status"\s*:\s*"failed"/i.test(resStr)
      );
    }
    return false;
  });

  if (publishedDeliverableOrReleaseTool || DELIVERABLE_TEXT_REF_RE.test(withoutFences)) {
    reasons.push("deliverable");
  }

  const plainForQuestion = stripCodeAndUrlsForQuestionDetection(replyText);
  if (
    plainForQuestion.includes("？") ||
    ASCII_SENTENCE_QUESTION_RE.test(plainForQuestion) ||
    USER_CONFIRM_PHRASE_ZH_RE.test(plainForQuestion) ||
    USER_CONFIRM_PHRASE_EN_RE.test(plainForQuestion)
  ) {
    reasons.push("question_or_confirm");
  }

  return { matched: reasons.length > 0, reasons };
}

/**
 * Scheme A Auto-Wake expansion policy (Daemon single source of truth):
 * Auto-expands whenever the turn:
 * 1. Has an anomaly, decision card, or release failure;
 * 2. Explicitly carries `[FINAL_DELIVERY]` (backward-compatible);
 * 3. Stopped waiting for the user (did NOT dispatch rework/continuation/new task AND no Worker
 *    in the involved project(s) remains `running`/`provisioning`);
 * 4. Contains user-facing images/file links, deliverables, or questions/confirmations;
 * 5. Was interrupted after already producing substantive progress/actions.
 *
 * Collapses to `↳ 后台验收` ONLY for pure intermediate handoffs (rework / next-step dispatch /
 * sibling still running in background with none of the user-facing signals above).
 */
export function evaluateAutoWakeExpandPolicy(input: {
  explicitFinalDelivery: boolean;
  hasAnomaly: boolean;
  calledAskDecision: boolean;
  releaseFailed: boolean;
  replyText: string;
  traceSteps: ReadonlyArray<AutoWakeTraceStepLike>;
  hasRunningProjectWorkers: boolean;
  interruptedWithProgress?: boolean;
}): {
  shouldExpand: boolean;
  isFinalDelivery: boolean;
  dispatchedContinuation: boolean;
  reasons: AutoWakeExpandReason[];
} {
  const reasons: AutoWakeExpandReason[] = [];
  if (input.hasAnomaly) reasons.push("anomaly");
  if (input.calledAskDecision) reasons.push("decision");
  if (input.releaseFailed) reasons.push("release_failed");
  if (input.explicitFinalDelivery) reasons.push("explicit_marker");
  if (input.interruptedWithProgress) reasons.push("interrupted_with_progress");

  const dispatchedContinuation = detectAutoWakeContinuationDispatch(input.traceSteps);
  const stoppedWaitingForUser = !dispatchedContinuation && !input.hasRunningProjectWorkers;
  if (stoppedWaitingForUser) {
    reasons.push("stopped_waiting_user");
  }

  const userFacing = detectAutoWakeUserFacingContent(input.replyText, input.traceSteps);
  for (const r of userFacing.reasons) {
    reasons.push(r);
  }

  const isFinalDelivery =
    input.explicitFinalDelivery || stoppedWaitingForUser || userFacing.matched;
  const shouldExpand =
    input.hasAnomaly ||
    input.calledAskDecision ||
    input.releaseFailed ||
    isFinalDelivery ||
    input.interruptedWithProgress === true;

  return {
    shouldExpand,
    isFinalDelivery,
    dispatchedContinuation,
    reasons,
  };
}
