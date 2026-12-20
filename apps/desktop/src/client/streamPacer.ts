/**
 * Adaptive Stream Pacer & Soft-Reveal Timing Engine for ANNA Desktop.
 *
 * Design principles (Kubai 030 — "Streaming text is about rhythm, not just visuals"):
 * 1. Smooth Pacing: releases bursty network deltas at a steady, readable cadence (CJK 2–4 chars,
 *    Latin word/short-segment) via `requestAnimationFrame` (with `setTimeout` fallback).
 * 2. Adaptive Catch-Up: scales per-frame release budget smoothly when buffer backlog grows so
 *    fast models never accumulate multi-second trailing lag; narrows back down when output slows.
 * 3. Crisp Turn Completion: drains any buffered tail smoothly within `flushDurationMs` (~160ms)
 *    once the turn completes, never leaving the reader waiting.
 * 4. Soft-Reveal Tail Window: tracks recently revealed character spans (`StreamRevealSpan[]`)
 *    with per-slice opacity progress so only the newest trailing characters fade in softly
 *    without touching or flickering settled historical paragraphs.
 * 5. Zero Background Waste: pauses pacing when hidden (`setVisible(false)`) and snaps cleanly
 *    when returning to a tab, honoring `reduceMotion` and cleaning up all timers on reset/dispose.
 */

export interface StreamPacerConfig {
  /** Target frame interval in ms (default 16ms ≈ 60fps). */
  frameBudgetMs: number;
  /** Minimum CJK characters released per frame at calm reading pace. */
  cjkStepMin: number;
  /** Maximum CJK characters released per frame at calm reading pace. */
  cjkStepMax: number;
  /** Latin words released per frame at calm reading pace. */
  latinWordsPerFrame: number;
  /** Max characters taken from a single unbroken ASCII/URL token per calm frame. */
  latinMaxCharsPerNormalStep: number;
  /** Backlog length (chars) above which adaptive catch-up acceleration engages. */
  catchupThresholdChars: number;
  /** Proportional catch-up gain applied to backlog above threshold. */
  catchupFactor: number;
  /** Soft cap on characters released per frame during normal (non-flushing) streaming. */
  maxCharsPerFrame: number;
  /** Backlog threshold (chars) for high-pressure fast drain (e.g. giant pasted bursts). */
  burstThresholdChars: number;
  /** Target total duration (ms) to smoothly drain remaining text after turn completion. */
  flushDurationMs: number;
  /** Minimum characters released per frame during completion flush. */
  minFlushCharsPerFrame: number;
  /** Duration (ms) for newly revealed trailing text to dissolve from `softRevealMinOpacity` to 1. */
  softRevealDurationMs: number;
  /** Starting opacity (0..1) for freshly revealed tail characters. */
  softRevealMinOpacity: number;
  /** Maximum number of trailing characters eligible for soft-reveal alpha blending. */
  softRevealMaxChars: number;
  /** Breathing cycle duration (ms) for the inline streaming caret. */
  cursorPulseDurationMs: number;
}

export const DEFAULT_STREAM_PACER_CONFIG: Readonly<StreamPacerConfig> = Object.freeze({
  frameBudgetMs: 16,
  cjkStepMin: 2,
  cjkStepMax: 4,
  latinWordsPerFrame: 1,
  latinMaxCharsPerNormalStep: 12,
  catchupThresholdChars: 36,
  catchupFactor: 0.16,
  maxCharsPerFrame: 64,
  burstThresholdChars: 420,
  flushDurationMs: 160,
  minFlushCharsPerFrame: 6,
  softRevealDurationMs: 140,
  softRevealMinOpacity: 0.36,
  softRevealMaxChars: 48,
  cursorPulseDurationMs: 960,
});

/** A recently revealed character slice at the tail of `displayedText`, with normalized opacity. */
export interface StreamRevealSlice {
  /** Number of characters (UTF-16 code units) in this slice. */
  length: number;
  /** Current opacity in `[softRevealMinOpacity, 1]`. */
  opacity: number;
}

export interface StreamPacerSnapshot {
  displayedText: string;
  targetText: string;
  pendingCount: number;
  isFlushing: boolean;
  isAnimating: boolean;
  /**
   * Recently revealed tail slices (ordered oldest -> newest, summing to the trailing fade window).
   * Empty when all displayed text has fully settled to opacity 1 (or when reduced motion is active).
   */
  revealTail: StreamRevealSlice[];
}

export interface StreamPacerScheduler {
  now: () => number;
  scheduleFrame: (cb: () => void) => number;
  cancelFrame: (handle: number) => void;
}

export interface StreamPacerOptions {
  config?: Partial<StreamPacerConfig>;
  /** Called whenever displayedText or soft-reveal opacities advance. */
  onUpdate: (snapshot: StreamPacerSnapshot) => void;
  /** Optional callback fired once a `finish()` flush finishes draining all buffered text. */
  onFlushComplete?: () => void;
  /** Optional reduce-motion predicate; when true, text snaps immediately with no fade tail. */
  isReducedMotion?: () => boolean;
  /** Optional custom clock/frame scheduler for deterministic unit testing. */
  scheduler?: StreamPacerScheduler;
}

export interface StreamPacer {
  /** Feed the latest cumulative target text for the current turn. */
  setTarget(text: string, turnId?: string): void;
  /** Append a raw delta string to the current target text. */
  pushDelta(delta: string, turnId?: string): void;
  /** Signal that the streaming turn ended; smoothly drains any buffered text within `flushDurationMs`. */
  finish(): void;
  /** Immediately reveal all buffered text and stop animation (e.g. on visibility restore or reduced motion). */
  flushImmediate(): void;
  /** Pause/resume pacing when the view is hidden/shown (zero background frame work). */
  setVisible(visible: boolean): void;
  /** Cancel timers and clear all buffered/displayed state (on conversation switch, abort, or unmount). */
  reset(): void;
  /** Alias for `reset()`, suitable for `cleanup(...)`. */
  dispose(): void;
  /** Read current snapshot synchronously. */
  getSnapshot(): StreamPacerSnapshot;
}

// ============================================================================
// Pure Tokenization & Budget Helpers (exported for unit tests)
// ============================================================================

const CJK_CODE_POINT_RE =
  /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/;
const CJK_TRAILING_PUNCT_RE = /^[，。！？；：、）》」』】…—·]/;
const LATIN_WORD_RE = /^[A-Za-z0-9_'-]+/;
const TRAILING_ASCII_PUNCT_AND_SPACE_RE = /^[.,;:!?)\]}"']*[\t ]*/;
const MD_SYNTAX_PREFIX_RE = /^(?:\n{1,2}|#{1,6}[ \t]|```[A-Za-z0-9_-]*\n?|\*\*|__|~~|`+|>[ \t]|[-*+][ \t]|\d+\.[ \t])/;

function isCjkChar(ch: string): boolean {
  return ch.length > 0 && CJK_CODE_POINT_RE.test(ch);
}

/**
 * Advances `index` by one full Unicode code point (never splitting UTF-16 surrogate pairs).
 */
function nextCodePointEnd(text: string, index: number): number {
  if (index >= text.length) return text.length;
  const cp = text.codePointAt(index);
  return cp !== undefined && cp > 0xffff ? Math.min(text.length, index + 2) : index + 1;
}

/**
 * Ensures a slice end index never falls between a high and low UTF-16 surrogate.
 */
function alignToCodePointBoundary(text: string, end: number): number {
  if (end <= 0) return 0;
  if (end >= text.length) return text.length;
  const prev = text.charCodeAt(end - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) {
    return Math.min(text.length, end + 1);
  }
  return end;
}

/**
 * Computes how many characters should be released on the current frame given current backlog
 * and flush state. Pure function for deterministic testing and tuning.
 */
export function computeFrameCharBudget(params: {
  backlog: number;
  flushing: boolean;
  flushElapsedMs: number;
  config?: StreamPacerConfig;
}): number {
  const cfg = params.config ?? DEFAULT_STREAM_PACER_CONFIG;
  const backlog = Math.max(0, params.backlog);
  if (backlog === 0) return 0;

  if (params.flushing) {
    const remainingMs = Math.max(0, cfg.flushDurationMs - params.flushElapsedMs);
    const remainingFrames = Math.max(1, Math.ceil(remainingMs / Math.max(1, cfg.frameBudgetMs)));
    return Math.max(cfg.minFlushCharsPerFrame, Math.ceil(backlog / remainingFrames));
  }

  // Calm base pace: 2–3 CJK chars (or 1 Latin word handled in tokenizer)
  if (backlog <= cfg.catchupThresholdChars) {
    // Gentle ramp between cjkStepMin and cjkStepMax as backlog fills within the calm zone
    const ratio = backlog / Math.max(1, cfg.catchupThresholdChars);
    return Math.max(
      cfg.cjkStepMin,
      Math.min(cfg.cjkStepMax, Math.round(cfg.cjkStepMin + ratio * (cfg.cjkStepMax - cfg.cjkStepMin))),
    );
  }

  // Adaptive catch-up zone
  const excess = backlog - cfg.catchupThresholdChars;
  let budget = cfg.cjkStepMax + Math.ceil(excess * cfg.catchupFactor);

  // High-pressure burst protection (e.g. huge delta chunk > 420 chars): prevent multi-second lag
  if (backlog > cfg.burstThresholdChars) {
    const burstBudget = Math.ceil(backlog / 12);
    budget = Math.max(budget, burstBudget);
    return Math.min(backlog, Math.max(cfg.maxCharsPerFrame, burstBudget));
  }

  return Math.min(backlog, Math.min(cfg.maxCharsPerFrame, budget));
}

/**
 * Picks the next natural chunk length (in UTF-16 code units) from `remaining` given `budget`:
 * - Keeps short Markdown syntax prefixes (`**`, `### `, `- `, ```` ``` ````) grouped with the
 *   following token when possible so unclosed syntax doesn't flash alone for a frame.
 * - Releases CJK at 2–4 chars (scaling with `budget`), attaching immediately following CJK punctuation.
 * - Releases Latin/ASCII at whole-word boundaries (1+ words scaling with `budget`), splitting
 *   overly long unbroken tokens (URLs, hashes) cleanly without stalling.
 * - Never splits surrogate pairs (emoji / supplementary CJK).
 */
export function takeNextStreamChunkLength(
  remaining: string,
  budget: number,
  config: StreamPacerConfig = DEFAULT_STREAM_PACER_CONFIG,
): number {
  if (!remaining) return 0;
  if (budget >= remaining.length) return remaining.length;

  let cursor = 0;

  // Group leading Markdown syntax marker so it doesn't appear as a lone dangling token
  const mdPrefix = MD_SYNTAX_PREFIX_RE.exec(remaining);
  if (mdPrefix && mdPrefix[0].length > 0 && mdPrefix[0].length < remaining.length) {
    cursor = mdPrefix[0].length;
    // If the prefix alone is a double-newline paragraph break, release it cleanly with the next unit
    if (cursor >= budget && !/^\n+$/.test(mdPrefix[0])) {
      return alignToCodePointBoundary(remaining, cursor);
    }
  }

  const isCalmPace = budget <= config.cjkStepMax;
  let wordsTaken = 0;

  while (cursor < remaining.length) {
    const slice = remaining.slice(cursor);

    // 1. Whitespace run (spaces/tabs/newlines)
    if (slice[0] === " " || slice[0] === "\t") {
      let wsEnd = 0;
      while (wsEnd < slice.length && (slice[wsEnd] === " " || slice[wsEnd] === "\t")) {
        wsEnd += 1;
      }
      cursor += wsEnd;
      if (cursor >= budget) break;
      continue;
    }

    if (slice[0] === "\n") {
      cursor += 1;
      if (cursor < remaining.length && remaining[cursor] === "\n") {
        cursor += 1;
      }
      // Stop right after a paragraph/line break if we've already gathered meaningful text
      if (cursor >= budget) break;
      continue;
    }

    // 2. Latin / alphanumeric word
    const latinMatch = LATIN_WORD_RE.exec(slice);
    if (latinMatch) {
      const wordLen = latinMatch[0].length;
      const maxSingleToken = Math.max(budget, config.latinMaxCharsPerNormalStep);
      if (wordLen > maxSingleToken) {
        // Long unbroken token (URL, file path, hash): release a bounded segment
        const step = Math.max(1, maxSingleToken - cursor > 0 ? maxSingleToken - cursor : maxSingleToken);
        cursor = Math.min(remaining.length, cursor + step);
        break;
      }
      cursor += wordLen;
      wordsTaken += 1;
      const tailMatch = TRAILING_ASCII_PUNCT_AND_SPACE_RE.exec(remaining.slice(cursor));
      if (tailMatch && tailMatch[0].length > 0) {
        cursor += tailMatch[0].length;
      }
      if (isCalmPace && wordsTaken >= config.latinWordsPerFrame) {
        break;
      }
      if (cursor >= budget) {
        break;
      }
      continue;
    }

    // 3. CJK character(s)
    const firstCpEnd = nextCodePointEnd(remaining, cursor);
    const firstChar = remaining.slice(cursor, firstCpEnd);
    if (isCjkChar(firstChar)) {
      cursor = firstCpEnd;
      // Attach immediately trailing CJK punctuation so it doesn't orphan on the next frame
      const punct = CJK_TRAILING_PUNCT_RE.exec(remaining.slice(cursor));
      if (punct && punct[0].length > 0) {
        cursor += punct[0].length;
      }
      if (cursor >= budget) {
        break;
      }
      continue;
    }

    // 4. Other punctuation / emoji / symbol
    cursor = firstCpEnd;
    if (cursor >= budget) {
      break;
    }
  }

  return Math.max(1, alignToCodePointBoundary(remaining, Math.min(cursor, remaining.length)));
}

// ============================================================================
// Default Platform Scheduler
// ============================================================================

function createDefaultScheduler(frameBudgetMs: number): StreamPacerScheduler {
  const hasRaf =
    typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function";
  const now = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

  if (hasRaf) {
    return {
      now,
      scheduleFrame: (cb) => requestAnimationFrame(() => cb()),
      cancelFrame: (handle) => cancelAnimationFrame(handle),
    };
  }
  return {
    now,
    scheduleFrame: (cb) => Number(setTimeout(cb, Math.max(4, frameBudgetMs))),
    cancelFrame: (handle) => clearTimeout(handle),
  };
}

// ============================================================================
// Stateful Pacer Controller
// ============================================================================

interface InternalRevealChunk {
  length: number;
  revealedAtMs: number;
}

export function createStreamPacer(options: StreamPacerOptions): StreamPacer {
  const cfg: StreamPacerConfig = {
    ...DEFAULT_STREAM_PACER_CONFIG,
    ...(options.config ?? {}),
  };
  const scheduler = options.scheduler ?? createDefaultScheduler(cfg.frameBudgetMs);
  const checkReducedMotion = () => {
    try {
      return Boolean(options.isReducedMotion?.());
    } catch {
      return false;
    }
  };

  let targetText = "";
  let displayedText = "";
  let activeTurnId = "";
  let visible = true;
  let flushing = false;
  let flushStartMs = 0;
  let frameHandle: number | null = null;
  let revealChunks: InternalRevealChunk[] = [];

  const cancelPendingFrame = () => {
    if (frameHandle !== null) {
      scheduler.cancelFrame(frameHandle);
      frameHandle = null;
    }
  };

  const pruneAndBuildRevealTail = (nowMs: number): StreamRevealSlice[] => {
    if (checkReducedMotion() || cfg.softRevealDurationMs <= 0 || revealChunks.length === 0) {
      revealChunks = [];
      return [];
    }

    const active: InternalRevealChunk[] = [];
    for (const chunk of revealChunks) {
      const elapsed = nowMs - chunk.revealedAtMs;
      if (elapsed < cfg.softRevealDurationMs) {
        active.push(chunk);
      }
    }
    revealChunks = active;

    if (active.length === 0) return [];

    // Cap trailing soft-reveal window to `softRevealMaxChars` from the newest end
    let totalChars = 0;
    const bounded: StreamRevealSlice[] = [];
    for (let i = active.length - 1; i >= 0; i -= 1) {
      const chunk = active[i]!;
      const remainingCap = cfg.softRevealMaxChars - totalChars;
      if (remainingCap <= 0) break;
      const len = Math.min(chunk.length, remainingCap);
      const t = Math.max(0, Math.min(1, (nowMs - chunk.revealedAtMs) / cfg.softRevealDurationMs));
      // Smooth ease-out cubic dissolve
      const eased = 1 - Math.pow(1 - t, 3);
      const opacity = cfg.softRevealMinOpacity + (1 - cfg.softRevealMinOpacity) * eased;
      bounded.unshift({ length: len, opacity: Math.min(1, Math.round(opacity * 1000) / 1000) });
      totalChars += len;
    }
    return bounded;
  };

  const buildSnapshot = (nowMs: number): StreamPacerSnapshot => {
    const revealTail = pruneAndBuildRevealTail(nowMs);
    const pendingCount = Math.max(0, targetText.length - displayedText.length);
    return {
      displayedText,
      targetText,
      pendingCount,
      isFlushing: flushing,
      isAnimating: frameHandle !== null || pendingCount > 0 || revealTail.length > 0,
      revealTail,
    };
  };

  const emit = (nowMs: number) => {
    options.onUpdate(buildSnapshot(nowMs));
  };

  const scheduleNextTick = () => {
    if (frameHandle !== null || !visible) return;
    frameHandle = scheduler.scheduleFrame(tick);
  };

  const appendRevealed = (chunkText: string, nowMs: number) => {
    if (!chunkText) return;
    displayedText += chunkText;
    if (!checkReducedMotion() && cfg.softRevealDurationMs > 0) {
      revealChunks.push({ length: chunkText.length, revealedAtMs: nowMs });
    }
  };

  const tick = () => {
    frameHandle = null;
    if (!visible) return;

    const nowMs = scheduler.now();
    const backlog = targetText.length - displayedText.length;

    if (backlog > 0) {
      if (checkReducedMotion()) {
        displayedText = targetText;
        revealChunks = [];
      } else {
        const budget = computeFrameCharBudget({
          backlog,
          flushing,
          flushElapsedMs: flushing ? nowMs - flushStartMs : 0,
          config: cfg,
        });
        const remaining = targetText.slice(displayedText.length);
        const takeLen = takeNextStreamChunkLength(remaining, budget, cfg);
        appendRevealed(remaining.slice(0, takeLen), nowMs);
      }
    }

    const snap = buildSnapshot(nowMs);
    const finishedFlushing = flushing && snap.pendingCount === 0;
    if (finishedFlushing) {
      flushing = false;
    }

    options.onUpdate({
      ...snap,
      isFlushing: flushing,
      isAnimating: snap.pendingCount > 0 || snap.revealTail.length > 0,
    });

    if (finishedFlushing) {
      options.onFlushComplete?.();
    }

    if (snap.pendingCount > 0 || snap.revealTail.length > 0) {
      scheduleNextTick();
    }
  };

  const resetInternal = (shouldEmit: boolean) => {
    cancelPendingFrame();
    targetText = "";
    displayedText = "";
    activeTurnId = "";
    flushing = false;
    flushStartMs = 0;
    revealChunks = [];
    if (shouldEmit) {
      emit(scheduler.now());
    }
  };

  return {
    setTarget(text: string, turnId = "") {
      const nowMs = scheduler.now();
      const turnChanged = Boolean(turnId && activeTurnId && turnId !== activeTurnId);
      const textReset = !text.startsWith(displayedText) || turnChanged;

      if (turnId) {
        activeTurnId = turnId;
      }

      if (text.length === 0) {
        if (targetText.length > 0 || displayedText.length > 0 || frameHandle !== null) {
          resetInternal(true);
        }
        return;
      }

      if (textReset) {
        cancelPendingFrame();
        displayedText = "";
        revealChunks = [];
        flushing = false;
      }

      // Receiving fresh text cancels any prior flushing state
      if (text.length > targetText.length) {
        flushing = false;
      }
      targetText = text;

      if (!visible) {
        // Zero background work while tab is hidden; keep targetText up to date
        return;
      }

      if (checkReducedMotion()) {
        cancelPendingFrame();
        displayedText = targetText;
        revealChunks = [];
        emit(nowMs);
        return;
      }

      // First-chunk synchronous reveal: eliminates initial blank-frame delay and keeps layout
      // immediately observable right after the first delta arrives.
      if (displayedText.length === 0 && targetText.length > 0) {
        const budget = computeFrameCharBudget({
          backlog: targetText.length,
          flushing: false,
          flushElapsedMs: 0,
          config: cfg,
        });
        const takeLen = takeNextStreamChunkLength(targetText, budget, cfg);
        appendRevealed(targetText.slice(0, takeLen), nowMs);
        emit(nowMs);
        if (displayedText.length < targetText.length || revealChunks.length > 0) {
          scheduleNextTick();
        }
        return;
      }

      if (displayedText.length < targetText.length) {
        scheduleNextTick();
      }
    },

    pushDelta(delta: string, turnId = "") {
      if (!delta) return;
      const turnChanged = Boolean(turnId && activeTurnId && turnId !== activeTurnId);
      const nextTarget = turnChanged ? delta : targetText + delta;
      this.setTarget(nextTarget, turnId);
    },

    finish() {
      const nowMs = scheduler.now();
      if (displayedText.length >= targetText.length) {
        flushing = false;
        if (revealChunks.length > 0 && visible && !checkReducedMotion()) {
          scheduleNextTick();
        } else {
          revealChunks = [];
          emit(nowMs);
        }
        options.onFlushComplete?.();
        return;
      }
      if (!visible || checkReducedMotion()) {
        this.flushImmediate();
        options.onFlushComplete?.();
        return;
      }
      flushing = true;
      flushStartMs = nowMs;
      scheduleNextTick();
    },

    flushImmediate() {
      cancelPendingFrame();
      flushing = false;
      revealChunks = [];
      if (displayedText !== targetText) {
        displayedText = targetText;
      }
      emit(scheduler.now());
    },

    setVisible(nextVisible: boolean) {
      if (visible === nextVisible) return;
      visible = nextVisible;
      if (!visible) {
        cancelPendingFrame();
        return;
      }
      // Returning to a visible tab: snap already-accumulated backlog cleanly without replaying
      // old text from zero, so tab switches stay crisp and instant.
      if (displayedText !== targetText) {
        this.flushImmediate();
      }
    },

    reset() {
      resetInternal(true);
    },

    dispose() {
      resetInternal(false);
    },

    getSnapshot() {
      return buildSnapshot(scheduler.now());
    },
  };
}
