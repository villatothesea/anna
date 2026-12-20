/**
 * O-P0-2: Session-start frozen global memory prefix snapshot + tail `<memory_delta>` builder.
 *
 * Why:
 * - Mutating `global_memory` mid-session used to change `buildAnnaGlobalSystemPrompt()` byte-for-byte,
 *   busting the LLM Prefix KV-Cache (both `claude --append-system-prompt-file` and ACP/Codex `<system_update>`).
 * - With frozen session snapshots, the prefix memory list stays 100% byte-identical for the entire
 *   lifetime of a CLI session (`externalSid`), while mid-session additions / updates / deletions are
 *   appended at the tail of the user turn as `<memory_delta>...</memory_delta>` only when changed.
 */
import type { GlobalMemoryItemDTO } from "@anna/shared";
import { shortHash } from "./turn-input.ts";
import { sanitizeMemoryForPrompt } from "../db/memory-security.ts";

const MAX_FROZEN_SESSIONS = 256;
const MAX_DELTA_ITEM_CHARS = 600;

function clipText(text: string, maxLen: number): string {
  const clean = sanitizeMemoryForPrompt(text);
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`;
}

function cloneMemoryItems(items: GlobalMemoryItemDTO[]): GlobalMemoryItemDTO[] {
  return items.map((m) => ({ ...m }));
}

export interface MemoryDeltaComputation {
  added: GlobalMemoryItemDTO[];
  updated: GlobalMemoryItemDTO[];
  removedIds: string[];
  hasChanges: boolean;
}

export function computeGlobalMemoryDelta(
  frozenItems: readonly GlobalMemoryItemDTO[],
  liveItems: readonly GlobalMemoryItemDTO[],
): MemoryDeltaComputation {
  const frozenById = new Map<string, GlobalMemoryItemDTO>();
  for (const item of frozenItems) {
    frozenById.set(item.id, item);
  }
  const liveById = new Map<string, GlobalMemoryItemDTO>();
  for (const item of liveItems) {
    liveById.set(item.id, item);
  }

  const added: GlobalMemoryItemDTO[] = [];
  const updated: GlobalMemoryItemDTO[] = [];
  const removedIds: string[] = [];

  for (const item of liveItems) {
    const prev = frozenById.get(item.id);
    if (!prev) {
      added.push(item);
    } else if (prev.content !== item.content || prev.category !== item.category) {
      updated.push(item);
    }
  }
  for (const item of frozenItems) {
    if (!liveById.has(item.id)) {
      removedIds.push(item.id);
    }
  }

  added.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  updated.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  removedIds.sort((a, b) => a.localeCompare(b));

  return {
    added,
    updated,
    removedIds,
    hasChanges: added.length > 0 || updated.length > 0 || removedIds.length > 0,
  };
}

export function formatMemoryDeltaBlock(input: {
  baseVersion: number;
  currentVersion: number;
  delta: MemoryDeltaComputation;
}): string | null {
  if (!input.delta.hasChanges) return null;
  const lines: string[] = [
    `<memory_delta base_version="${input.baseVersion}" current_version="${input.currentVersion}">`,
    "会话启动后全局记忆已变更（以下增量覆盖前缀快照中的对应条目，前缀保持冻结以复用 KV-Cache）：",
  ];
  for (const m of input.delta.added) {
    lines.push(`+ [${m.category.toUpperCase()}] [${m.id}] ${clipText(m.content, MAX_DELTA_ITEM_CHARS)}`);
  }
  for (const m of input.delta.updated) {
    lines.push(`~ [${m.category.toUpperCase()}] [${m.id}] ${clipText(m.content, MAX_DELTA_ITEM_CHARS)}`);
  }
  for (const id of input.delta.removedIds) {
    lines.push(`- [REMOVED] [${id}]`);
  }
  lines.push("</memory_delta>");
  return lines.join("\n");
}

interface FrozenMemoryEntry {
  frozenVersion: number;
  frozenItems: GlobalMemoryItemDTO[];
  /** P1-02: Last memory view actually delivered to this session (so add-then-delete emits removal delta!). */
  lastDeliveredItems: GlobalMemoryItemDTO[];
  lastDeliveredVersion: number;
  /** Hash of the last `<memory_delta>` block actually committed into this session. */
  lastDeliveredDeltaHash: string | null;
}

export interface ResolvedSessionMemory {
  /** Frozen memory list to feed into `buildAnnaGlobalSystemPrompt` (byte-stable across turns). */
  prefixMemory: GlobalMemoryItemDTO[];
  /** Tail `<memory_delta>` block to append after user prompt, or `null` if unchanged since last turn. */
  memoryDeltaBlock: string | null;
  /** True if a brand-new frozen snapshot was created for this turn (fresh/new session). */
  isFreshSnapshot: boolean;
  /** Call once the turn settles with the real CLI sessionId to bind & advance delta delivery state. */
  commit: (actualSessionId: string | null | undefined) => void;
}

/**
 * Bounded LRU cache storing frozen session-start global memory snapshots keyed by `(scopeKey, sessionId)`.
 */
export class GlobalMemorySessionSnapshotCache {
  private readonly entries = new Map<string, FrozenMemoryEntry>();

  private key(scopeKey: string, sessionId: string): string {
    return `${scopeKey}\u0000${sessionId}`;
  }

  private setEntry(scopeKey: string, sessionId: string, entry: FrozenMemoryEntry): void {
    const k = this.key(scopeKey, sessionId);
    this.entries.delete(k);
    this.entries.set(k, entry);
    while (this.entries.size > MAX_FROZEN_SESSIONS) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  public getSnapshot(scopeKey: string, sessionId: string): FrozenMemoryEntry | null {
    return this.entries.get(this.key(scopeKey, sessionId)) ?? null;
  }

  public resolveForTurn(input: {
    scopeKey: string;
    sessionId: string | null | undefined;
    isFreshSession?: boolean;
    liveMemory: GlobalMemoryItemDTO[];
    liveVersion: number;
  }): ResolvedSessionMemory {
    const sid = input.sessionId?.trim() || null;
    const existing = !input.isFreshSession && sid ? this.getSnapshot(input.scopeKey, sid) : null;

    if (!existing) {
      const frozenItems = cloneMemoryItems(input.liveMemory);
      const frozenVersion = input.liveVersion;
      return {
        prefixMemory: frozenItems,
        memoryDeltaBlock: null,
        isFreshSnapshot: true,
        commit: (actualSid) => {
          if (input.isFreshSession) return;
          const targetSid = actualSid?.trim() || sid;
          if (!targetSid) return;
          this.setEntry(input.scopeKey, targetSid, {
            frozenVersion,
            frozenItems,
            lastDeliveredItems: frozenItems,
            lastDeliveredVersion: frozenVersion,
            lastDeliveredDeltaHash: null,
          });
        },
      };
    }

    // P1-02: Diff against `lastDeliveredItems` (not only initial `frozenItems`) so adding a memory
    // on Turn N and deleting it on Turn N+1 cleanly emits `- [REMOVED] [<id>]`!
    const delta = computeGlobalMemoryDelta(existing.lastDeliveredItems, input.liveMemory);
    const fullDeltaBlock = formatMemoryDeltaBlock({
      baseVersion: existing.lastDeliveredVersion,
      currentVersion: input.liveVersion,
      delta,
    });
    const currentDeltaHash = fullDeltaBlock ? shortHash(fullDeltaBlock) : null;
    const needsDelivery =
      currentDeltaHash !== null && currentDeltaHash !== existing.lastDeliveredDeltaHash;
    const nextDeliveredItems = cloneMemoryItems(input.liveMemory);

    return {
      prefixMemory: existing.frozenItems,
      memoryDeltaBlock: needsDelivery ? fullDeltaBlock : null,
      isFreshSnapshot: false,
      commit: (actualSid) => {
        const targetSid = actualSid?.trim() || sid;
        if (!targetSid) return;
        if (targetSid !== sid) {
          // CLI fell back to a brand-new session ID: freeze live state for the new session.
          this.setEntry(input.scopeKey, targetSid, {
            frozenVersion: input.liveVersion,
            frozenItems: nextDeliveredItems,
            lastDeliveredItems: nextDeliveredItems,
            lastDeliveredVersion: input.liveVersion,
            lastDeliveredDeltaHash: null,
          });
          return;
        }
        this.setEntry(input.scopeKey, targetSid, {
          frozenVersion: existing.frozenVersion,
          frozenItems: existing.frozenItems,
          lastDeliveredItems: needsDelivery ? nextDeliveredItems : existing.lastDeliveredItems,
          lastDeliveredVersion: needsDelivery ? input.liveVersion : existing.lastDeliveredVersion,
          lastDeliveredDeltaHash: currentDeltaHash,
        });
      },
    };
  }

  public invalidateScope(scopeKey: string): void {
    const prefix = `${scopeKey}\u0000`;
    for (const k of Array.from(this.entries.keys())) {
      if (k.startsWith(prefix)) {
        this.entries.delete(k);
      }
    }
  }

  public clear(): void {
    this.entries.clear();
  }
}

/** Process-wide global memory snapshot cache shared across turns. */
export const globalMemorySnapshotCache = new GlobalMemorySessionSnapshotCache();
