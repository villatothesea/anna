/**
 * Lightweight, zero-overhead-by-default diagnostic ring buffer for ChatView scrolling & virtualization (C-258).
 *
 * Activation (all opt-in; disabled by default -> single boolean branch, zero allocations):
 * - Environment variable: `ANNA_CHAT_SCROLL_DIAG=1` (and optional `ANNA_CHAT_SCROLL_DIAG_JSONL=1`)
 * - Runtime/test toggle: `setChatScrollDiagEnabled(true)` or `globalThis.__ANNA_CHAT_SCROLL_DIAG__.enable()`
 */

export type ChatScrollDiagEventType =
  | "wheel"
  | "scroll"
  | "scrollTo"
  | "scrollToEnd"
  | "viewportLayout"
  | "contentLayout"
  | "visibility"
  | "focus"
  | "virtualize"
  | "compensate"
  | "dampened";

export interface ChatScrollDiagEvent {
  ts: number;
  convKey?: string;
  event: ChatScrollDiagEventType;
  offsetY?: number;
  contentH?: number;
  viewportH?: number;
  followMode?: boolean;
  targetY?: number;
  deltaY?: number;
  deltaMode?: "points" | "lines";
  distance?: number;
  detail?: string;
}

export const CHAT_SCROLL_DIAG_CAPACITY = 512;

function readEnvFlag(name: string): boolean {
  try {
    const g = globalThis as unknown as {
      process?: { env?: Record<string, string | undefined> };
    };
    const v = g.process?.env?.[name];
    return v === "1" || v === "true";
  } catch {
    return false;
  }
}

let diagEnabled = readEnvFlag("ANNA_CHAT_SCROLL_DIAG");
let diagJsonl = readEnvFlag("ANNA_CHAT_SCROLL_DIAG_JSONL");

const ringBuffer: ChatScrollDiagEvent[] = [];
let writeCursor = 0;
let totalWritten = 0;

export function isChatScrollDiagEnabled(): boolean {
  return diagEnabled;
}

export function setChatScrollDiagEnabled(enabled: boolean): void {
  diagEnabled = Boolean(enabled);
}

export function setChatScrollDiagJsonl(enabled: boolean): void {
  diagJsonl = Boolean(enabled);
}

export function clearChatScrollDiagEvents(): void {
  ringBuffer.length = 0;
  writeCursor = 0;
  totalWritten = 0;
}

export function recordChatScrollDiag(
  entry: Omit<ChatScrollDiagEvent, "ts"> & { ts?: number },
): void {
  if (!diagEnabled) return;
  const full: ChatScrollDiagEvent = {
    ts: entry.ts ?? Date.now(),
    ...entry,
  };
  if (ringBuffer.length < CHAT_SCROLL_DIAG_CAPACITY) {
    ringBuffer.push(full);
  } else {
    ringBuffer[writeCursor] = full;
  }
  writeCursor = (writeCursor + 1) % CHAT_SCROLL_DIAG_CAPACITY;
  totalWritten += 1;

  if (diagJsonl) {
    try {
      console.log(`[ANNA_SCROLL_DIAG] ${JSON.stringify(full)}`);
    } catch {
      // ignore
    }
  }
}

/** Returns chronological events currently stored in the ring buffer (oldest -> newest). */
export function getChatScrollDiagEvents(): ChatScrollDiagEvent[] {
  if (ringBuffer.length < CHAT_SCROLL_DIAG_CAPACITY) {
    return ringBuffer.slice();
  }
  return [...ringBuffer.slice(writeCursor), ...ringBuffer.slice(0, writeCursor)];
}

export function getChatScrollDiagTotalCount(): number {
  return totalWritten;
}

export function formatChatScrollDiagJsonl(): string {
  return getChatScrollDiagEvents()
    .map((e) => JSON.stringify(e))
    .join("\n");
}

// Expose lightweight global handle for runtime debugging and headless probes
try {
  const g = globalThis as unknown as {
    __ANNA_CHAT_SCROLL_DIAG__?: {
      isEnabled: () => boolean;
      enable: (jsonl?: boolean) => void;
      disable: () => void;
      clear: () => void;
      getEvents: () => ChatScrollDiagEvent[];
      toJsonl: () => string;
    };
  };
  if (!g.__ANNA_CHAT_SCROLL_DIAG__) {
    g.__ANNA_CHAT_SCROLL_DIAG__ = {
      isEnabled: isChatScrollDiagEnabled,
      enable: (jsonl = false) => {
        setChatScrollDiagEnabled(true);
        setChatScrollDiagJsonl(jsonl);
      },
      disable: () => {
        setChatScrollDiagEnabled(false);
        setChatScrollDiagJsonl(false);
      },
      clear: clearChatScrollDiagEvents,
      getEvents: getChatScrollDiagEvents,
      toJsonl: formatChatScrollDiagJsonl,
    };
  }
} catch {
  // ignore restricted global environments
}
