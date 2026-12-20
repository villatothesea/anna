/**
 * Bounded post-exit pipe drain helper for one-shot CLI subprocesses.
 *
 * On Windows, a CLI child process can exit cleanly (`exitCode === 0`), resolving `proc.exited`,
 * while a detached/background grandchild still holds an inherited stdout/stderr handle open.
 * Awaiting `for await (chunk of proc.stdout)` or `new Response(proc.stderr).text()` forever
 * would strand the turn in `running` indefinitely even though the CLI process is already gone.
 *
 * Once `proc.exited` resolves, this helper allows a bounded grace window (default 400ms) for
 * buffered pipe data to finish draining, then cleanly cancels any stuck readers and settles
 * with the real process `exitCode`.
 */

export const DEFAULT_POST_EXIT_DRAIN_GRACE_MS = 400;
export const DEFAULT_POST_RESULT_DRAIN_GRACE_MS = 2_000;

export interface ProcessExitDrainResult {
  exitCode: number;
  stderrText: string;
  drainTimedOut: boolean;
  /** True when a stream-json terminal envelope (`result` / `turn.completed`) arrived but the child/grandchild did not EOF/exit within `postResultDrainGraceMs`. */
  resultDrainTimedOut?: boolean;
}

export async function awaitProcessExitAndDrain(params: {
  exited: Promise<number>;
  stdoutDone: Promise<void>;
  stderrStream: ReadableStream<Uint8Array> | null | undefined;
  postExitDrainGraceMs?: number;
  /** Optional signal resolved once the CLI emits its terminal JSON envelope (`result` / `turn.completed`). */
  terminalSignal?: Promise<void>;
  /** Bounded grace window after `terminalSignal` before cancelling stuck readers and cleaning up inherited grandchildren (default 2000ms). */
  postResultDrainGraceMs?: number;
  onDrainTimeout?: () => void;
  /** Invoked on non-empty stderr chunks while the process is running (used to refresh liveness heartbeat). */
  onStderrChunk?: (chunkText: string) => void;
  /** Invoked if `terminalSignal` fired but exit/EOF did not complete within `postResultDrainGraceMs` (e.g. kill residual grandchild tree). */
  onResultDrainTimeout?: () => void | Promise<void>;
}): Promise<ProcessExitDrainResult> {
  const graceMs = Math.max(20, params.postExitDrainGraceMs ?? DEFAULT_POST_EXIT_DRAIN_GRACE_MS);
  const resultGraceMs = Math.max(
    20,
    params.postResultDrainGraceMs ?? DEFAULT_POST_RESULT_DRAIN_GRACE_MS,
  );

  // Drain stderr incrementally so we always preserve whatever arrived before any post-exit timeout.
  let stderrText = "";
  let cancelStderrReader: (() => void) | null = null;
  const stderrDone = (async () => {
    if (!params.stderrStream) return;
    const decoder = new TextDecoder();
    const reader = params.stderrStream.getReader();
    cancelStderrReader = () => {
      void reader.cancel().catch(() => {});
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const chunkText = decoder.decode(value, { stream: true });
          stderrText += chunkText;
          if (chunkText.trim().length > 0 && params.onStderrChunk) {
            try {
              params.onStderrChunk(chunkText);
            } catch {
              // best-effort heartbeat
            }
          }
        }
      }
      stderrText += decoder.decode();
    } catch {
      // ignore stream cancellation / closed pipe errors
    } finally {
      cancelStderrReader = null;
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
  })();

  // Prevent unhandled rejection if stdoutDone rejects while we await exitCode.
  const safeStdoutDone = params.stdoutDone.catch(() => {});

  // Race `proc.exited` against a bounded post-result grace window when the CLI has already
  // emitted its terminal JSON envelope (`result` / `turn.completed`), guarding against Windows
  // background grandchildren keeping stdout/process open indefinitely.
  let resultTimer: ReturnType<typeof setTimeout> | null = null;
  let settledByExit = false;
  const exitWait = params.exited.then((code) => {
    settledByExit = true;
    return { kind: "exited" as const, exitCode: code };
  });

  let outcome: { kind: "exited"; exitCode: number } | { kind: "result_timeout" };
  if (params.terminalSignal) {
    const resultTimeoutWait = params.terminalSignal.then(
      () =>
        new Promise<{ kind: "result_timeout" }>((resolve) => {
          if (settledByExit) return;
          resultTimer = setTimeout(() => {
            resultTimer = null;
            resolve({ kind: "result_timeout" });
          }, resultGraceMs);
        }),
    );
    outcome = await Promise.race([exitWait, resultTimeoutWait]);
    if (resultTimer) {
      clearTimeout(resultTimer);
      resultTimer = null;
    }
  } else {
    outcome = await exitWait;
  }

  if (outcome.kind === "result_timeout") {
    try {
      (cancelStderrReader as (() => void) | null)?.();
    } catch {
      // ignore
    }
    try {
      params.onDrainTimeout?.();
    } catch {
      // ignore
    }
    try {
      await params.onResultDrainTimeout?.();
    } catch {
      // ignore
    }
    return { exitCode: 0, stderrText, drainTimedOut: true, resultDrainTimedOut: true };
  }

  const exitCode = outcome.exitCode;

  // The OS process has genuinely exited; allow buffered stdout/stderr to flush within `graceMs`.
  let drainTimedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  await Promise.race([
    Promise.all([safeStdoutDone, stderrDone]),
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        drainTimedOut = true;
        resolve();
      }, graceMs);
    }),
  ]);
  if (timer) clearTimeout(timer);

  if (drainTimedOut) {
    try {
      (cancelStderrReader as (() => void) | null)?.();
    } catch {
      // ignore
    }
    try {
      params.onDrainTimeout?.();
    } catch {
      // ignore
    }
  }

  return { exitCode, stderrText, drainTimedOut, resultDrainTimedOut: false };
}
