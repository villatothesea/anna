import type { ActiveStreamSnapshotDTO, AgentLogItemDTO, ChatChannel } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";

interface PendingDelta {
  channel: ChatChannel;
  turnId: string;
  senderName: string;
  projectId?: string;
  subAgentId?: string;
  meetingId?: string;
  textDelta: string;
}

const MAX_ACTIVE_STREAM_CHARS = 256 * 1024;
const MAX_ACTIVE_STREAMS = 32;
const ACTIVE_STREAM_TTL_MS = 30 * 60_000;

/**
 * 33ms (30fps) coalescer for high-frequency transient `chat.delta` and `subagent.log` events.
 * Also maintains bounded in-memory snapshots of currently streaming turns so a newly attached UI
 * (`ui_only` hot-swap / UI-only restart / WS reconnect) restores in-flight text without losing the prefix.
 */
export class FrameCoalescer {
  private readonly journal: EventJournal;
  private readonly intervalMs: number;
  private readonly pendingDeltas = new Map<string, PendingDelta>();
  private readonly activeStreams = new Map<string, ActiveStreamSnapshotDTO>();
  private readonly pendingLogs = new Map<
    string,
    { projectId?: string; logs: AgentLogItemDTO[] }
  >();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(journal: EventJournal, intervalMs = 33) {
    this.journal = journal;
    this.intervalMs = intervalMs;
  }

  public pushChatDelta(input: {
    channel: ChatChannel;
    turnId: string;
    senderName: string;
    textDelta: string;
    projectId?: string;
    subAgentId?: string;
    meetingId?: string;
  }): void {
    if (!input.textDelta) return;
    const key = `${input.channel}:${input.turnId}`;
    const existing = this.pendingDeltas.get(key);
    if (existing) {
      existing.textDelta += input.textDelta;
    } else {
      this.pendingDeltas.set(key, { ...input });
    }

    // Track full accumulated text of this in-flight turn for seamless UI attach/reconnect
    const now = Date.now();
    const active = this.activeStreams.get(key);
    if (active) {
      const combined = active.text + input.textDelta;
      active.text =
        combined.length > MAX_ACTIVE_STREAM_CHARS
          ? combined.slice(combined.length - MAX_ACTIVE_STREAM_CHARS)
          : combined;
      if (input.senderName) active.senderName = input.senderName;
      active.updatedAt = now;
    } else {
      if (this.activeStreams.size >= MAX_ACTIVE_STREAMS) {
        this.pruneStaleStreams(now);
        if (this.activeStreams.size >= MAX_ACTIVE_STREAMS) {
          const oldestKey = this.activeStreams.keys().next().value;
          if (oldestKey) this.activeStreams.delete(oldestKey);
        }
      }
      const initialText =
        input.textDelta.length > MAX_ACTIVE_STREAM_CHARS
          ? input.textDelta.slice(input.textDelta.length - MAX_ACTIVE_STREAM_CHARS)
          : input.textDelta;
      this.activeStreams.set(key, {
        channel: input.channel,
        turnId: input.turnId,
        senderName: input.senderName,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
        ...(input.meetingId ? { meetingId: input.meetingId } : {}),
        text: initialText,
        updatedAt: now,
      });
    }

    this.scheduleFlush();
  }

  /** Removes the in-flight stream snapshot for a completed or aborted turn. */
  public clearTurnStreams(turnId: string): void {
    if (!turnId) return;
    for (const [key, entry] of this.activeStreams.entries()) {
      if (entry.turnId === turnId) {
        this.activeStreams.delete(key);
      }
    }
  }

  /** Clears all tracked in-flight stream snapshots (e.g. daemon shutdown). */
  public clearAllStreams(): void {
    this.activeStreams.clear();
  }

  /** Returns cloned snapshots of all currently active in-flight streams. */
  public getActiveStreams(): ActiveStreamSnapshotDTO[] {
    this.pruneStaleStreams(Date.now());
    if (this.activeStreams.size === 0) return [];
    return Array.from(this.activeStreams.values()).map((s) => ({ ...s }));
  }

  private pruneStaleStreams(now: number): void {
    for (const [key, entry] of this.activeStreams.entries()) {
      if (now - entry.updatedAt > ACTIVE_STREAM_TTL_MS) {
        this.activeStreams.delete(key);
      }
    }
  }

  public pushSubAgentLog(
    subAgentId: string,
    log: AgentLogItemDTO,
    projectId?: string,
  ): void {
    const existing = this.pendingLogs.get(subAgentId);
    if (existing) {
      existing.logs.push(log);
    } else {
      this.pendingLogs.set(subAgentId, {
        ...(projectId ? { projectId } : {}),
        logs: [log],
      });
    }
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushNow();
    }, this.intervalMs);
  }

  public flushNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.pendingDeltas.size > 0) {
      const entries = Array.from(this.pendingDeltas.values());
      this.pendingDeltas.clear();
      for (const d of entries) {
        this.journal.emitTransient({
          type: "chat.delta",
          ...(d.projectId ? { projectId: d.projectId } : {}),
          ...(d.subAgentId ? { subAgentId: d.subAgentId } : {}),
          ...(d.meetingId ? { meetingId: d.meetingId } : {}),
          payload: {
            channel: d.channel,
            turnId: d.turnId,
            senderName: d.senderName,
            textDelta: d.textDelta,
          },
        });
      }
    }

    if (this.pendingLogs.size > 0) {
      const entries = Array.from(this.pendingLogs.entries());
      this.pendingLogs.clear();
      for (const [subAgentId, bucket] of entries) {
        this.journal.emitTransient({
          type: "subagent.log",
          ...(bucket.projectId ? { projectId: bucket.projectId } : {}),
          subAgentId,
          payload: {
            subAgentId,
            logs: bucket.logs,
          },
        });
      }
    }
  }
}
