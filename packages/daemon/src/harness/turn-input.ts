/**
 * Cache-safe composition of the text a driver actually sends for one turn.
 *
 * Rules (owner requirement: continuity must never "forget" AND the prompt cache must stay hot):
 * - The STABLE system prompt is inlined into the user text ONLY on the first prompt of a NEW session
 *   (drivers whose CLI has no system-prompt channel: ACP / codex / agy-print). Claude passes it per run
 *   through `--append-system-prompt-file` instead (byte-stable, so the cached prefix survives).
 * - When resuming / reusing a session only the new user input is sent, plus:
 *   - `<system_update>` with the full stable prompt, once, if it changed since it was last sent into
 *     this very session (rare: memory / red lines / settings edits);
 *   - `<state_update>` (volatile numbers) appended AFTER the user input, only when it changed since the
 *     last state sent into this session. A new session always gets the current state once.
 * - `newSessionPreamble` (`<recent_conversation_handoff>`) is injected ONLY when a new session is really
 *   started — never on a successful resume / reuse.
 *
 * Hashes are tracked per (scope, sessionId) in memory (bounded LRU). After a daemon restart the
 * tracker is empty: a cold `session/load` / `--resume` then gets the current state once and the system
 * prompt is assumed unchanged (it only changes through this daemon).
 */
import { createHash } from "node:crypto";
import type { AgentTurnRequest } from "./driver.interface.ts";

const MAX_TRACKED_SESSIONS = 512;

export function shortHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

interface SessionPromptState {
  sysHash: string | null;
  stateHash: string | null;
  memoryDeltaHash: string | null;
  memoryPackHash: string | null;
}

/** Remembers what stable / volatile context each (scope, session) has already received. */
export class SessionPromptTracker {
  private readonly map = new Map<string, SessionPromptState>();

  private key(scope: string, sessionId: string): string {
    return `${scope}\u0000${sessionId}`;
  }

  public get(scope: string, sessionId: string): SessionPromptState | null {
    return this.map.get(this.key(scope, sessionId)) ?? null;
  }

  public record(scope: string, sessionId: string, patch: Partial<SessionPromptState>): void {
    const k = this.key(scope, sessionId);
    const cur = this.map.get(k) ?? {
      sysHash: null,
      stateHash: null,
      memoryDeltaHash: null,
      memoryPackHash: null,
    };
    this.map.delete(k); // re-insert → LRU order
    this.map.set(k, {
      sysHash: patch.sysHash !== undefined ? patch.sysHash : cur.sysHash,
      stateHash: patch.stateHash !== undefined ? patch.stateHash : cur.stateHash,
      memoryDeltaHash:
        patch.memoryDeltaHash !== undefined ? patch.memoryDeltaHash : cur.memoryDeltaHash,
      memoryPackHash:
        patch.memoryPackHash !== undefined ? patch.memoryPackHash : cur.memoryPackHash,
    });
    while (this.map.size > MAX_TRACKED_SESSIONS) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  public clear(): void {
    this.map.clear();
  }
}

/** Process-wide tracker shared by every driver. */
export const sessionPromptTracker = new SessionPromptTracker();

export function trackerScope(req: Pick<AgentTurnRequest, "sessionScopeKey" | "processGuardKey" | "cli">): string {
  return `${req.cli}:${req.sessionScopeKey ?? req.processGuardKey}`;
}

export function formatStateUpdate(state: string): string {
  return `<state_update>\n${state.trim()}\n</state_update>`;
}

export interface ComposedTurnInput {
  text: string;
  /** Whether the stable system prompt / preamble / state / memory delta / memory pack went into this text. */
  includedSystemPrompt: boolean;
  includedPreamble: boolean;
  includedState: boolean;
  includedMemoryDelta: boolean;
  includedMemoryPack: boolean;
  /** Call after a successful turn with the session id the agent actually used. */
  commit: (sessionId: string | null) => void;
}

/**
 * Builds the user-turn text.
 * @param newSession true when the driver starts a brand-new agent session for this turn
 * @param resumeSessionId the session being resumed / reused (ignored when `newSession`)
 * @param inlineSystemPrompt false for drivers that pass the system prompt out-of-band (claude)
 */
export function composeTurnInput(
  req: AgentTurnRequest,
  opts: { newSession: boolean; resumeSessionId?: string | null; inlineSystemPrompt: boolean; allowPreamble?: boolean },
): ComposedTurnInput {
  const scope = trackerScope(req);
  const sys = req.systemPrompt?.trim() ? req.systemPrompt : "";
  const state = req.stateUpdate?.trim() ? req.stateUpdate : "";
  const memDelta = req.memoryDelta?.trim() ? req.memoryDelta : "";
  // On fresh-session fallback (e.g., stale CLI resume failed), restore `freshSessionMemoryPack`
  // even if the pre-attempt resume pass had deduplicated `req.memoryPack` away.
  const memPack = opts.newSession
    ? (req.memoryPack?.trim() || req.freshSessionMemoryPack?.trim() || "")
    : (req.memoryPack?.trim() || "");
  const sysHash = sys ? shortHash(sys) : null;
  const stateHash = state ? shortHash(state) : null;
  const memDeltaHash = memDelta ? shortHash(memDelta) : null;
  const memPackHash = memPack ? shortHash(memPack) : null;
  const known = !opts.newSession && opts.resumeSessionId ? sessionPromptTracker.get(scope, opts.resumeSessionId) : null;

  const parts: string[] = [];
  let includedSystemPrompt = false;
  let includedPreamble = false;
  let includedState = false;
  let includedMemoryDelta = false;
  let includedMemoryPack = false;

  if (opts.newSession) {
    if (opts.inlineSystemPrompt && sys) {
      parts.push(sys, "---");
      includedSystemPrompt = true;
    }
    const preamble = req.newSessionPreamble?.trim();
    if (preamble && opts.allowPreamble !== false) {
      parts.push(preamble);
      includedPreamble = true;
    }
  } else if (opts.inlineSystemPrompt && sys && known?.sysHash && known.sysHash !== sysHash) {
    // The stable prompt really changed (settings edited) since this session last saw it.
    parts.push(`<system_update>\n${sys}\n</system_update>`);
    includedSystemPrompt = true;
  }

  parts.push(req.prompt);

  if (memDelta && !opts.newSession && (!known || known.memoryDeltaHash !== memDeltaHash)) {
    parts.push(memDelta);
    includedMemoryDelta = true;
  }

  if (memPack && (opts.newSession || !known || known.memoryPackHash !== memPackHash)) {
    parts.push(memPack);
    includedMemoryPack = true;
  }

  if (state && (opts.newSession || !known || known.stateHash !== stateHash)) {
    parts.push(formatStateUpdate(state));
    includedState = true;
  }

  return {
    text: parts.join("\n\n"),
    includedSystemPrompt,
    includedPreamble,
    includedState,
    includedMemoryDelta,
    includedMemoryPack,
    commit: (sessionId) => {
      if (!sessionId) return;
      sessionPromptTracker.record(scope, sessionId, {
        ...(sysHash !== null && (opts.newSession || includedSystemPrompt || !known?.sysHash) ? { sysHash } : {}),
        ...(includedState ? { stateHash } : {}),
        ...(includedMemoryDelta ? { memoryDeltaHash: memDeltaHash } : {}),
        ...(includedMemoryPack ? { memoryPackHash: memPackHash } : {}),
      });
    },
  };
}
