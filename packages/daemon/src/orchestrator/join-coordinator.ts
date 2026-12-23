/**
 * Persistent JoinCoordinator Barrier for parallel Worker waves (`joinGroup`).
 *
 * Holds individual Worker lifecycle settlements silently until either:
 *  - `joinPolicy === "all_settled"` and all `expectedCount` unique members have settled, OR
 *  - `joinPolicy === "fail_fast"` and any member hits `failed` / `blocked` / `verifyPassed === false`
 *    (or all `expectedCount` members settle cleanly).
 *
 * Releases ALL buffered members together so `anna:global` receives EXACTLY ONE aggregated
 * Auto-Wake instead of N serial wake-ups.
 */
import type { JoinGroupPolicy } from "@anna/shared";
import type { AnnaSqlite } from "../db/sqlite.ts";
import { safeJsonParse } from "../utils/id.ts";
import type { PendingAnnaWakeItem } from "./auto-wake.ts";

export interface JoinGroupRecord {
  groupId: string;
  projectId: string;
  expectedCount: number;
  joinPolicy: JoinGroupPolicy;
  status: "open" | "settled" | "failed_fast";
  settledMembers: PendingAnnaWakeItem[];
  createdAt: number;
  settledAt: number | null;
}

interface JoinGroupRow {
  group_id: string;
  project_id: string;
  expected_count: number;
  join_policy: string;
  status: string;
  settled_members_json: string;
  created_at: number;
  settled_at: number | null;
}

export type JoinSettlementOutcome =
  | {
      released: false;
      groupId: string;
      settledCount: number;
      expectedCount: number;
      joinPolicy: JoinGroupPolicy;
    }
  | {
      released: true;
      groupId: string;
      settledCount: number;
      expectedCount: number;
      joinPolicy: JoinGroupPolicy;
      triggeredFailFast: boolean;
      items: PendingAnnaWakeItem[];
    };

export class JoinCoordinator {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private mapRow(row: JoinGroupRow): JoinGroupRecord {
    const policy: JoinGroupPolicy = row.join_policy === "fail_fast" ? "fail_fast" : "all_settled";
    const status: JoinGroupRecord["status"] =
      row.status === "settled" || row.status === "failed_fast" ? row.status : "open";
    const members = safeJsonParse<PendingAnnaWakeItem[]>(row.settled_members_json, []);
    return {
      groupId: row.group_id,
      projectId: row.project_id,
      expectedCount: Math.max(1, Math.floor(row.expected_count || 1)),
      joinPolicy: policy,
      status,
      settledMembers: Array.isArray(members) ? members : [],
      createdAt: row.created_at,
      settledAt: row.settled_at,
    };
  }

  public registerOrEnsureGroup(input: {
    groupId: string;
    projectId: string;
    expectedCount: number;
    joinPolicy?: JoinGroupPolicy;
    /**
     * When true (invoked during `spawnSubAgent` for a new wave), any previously settled/closed
     * group sharing the same `groupId` is cleanly reset to `'open'` with an empty member buffer
     * so reusing a human-friendly group name (e.g. `qa_wave`) never leaks stale prior state.
     */
    forNewSpawn?: boolean;
    now?: number;
  }): JoinGroupRecord {
    const groupId = input.groupId.trim();
    const expectedCount = Math.max(1, Math.min(64, Math.floor(input.expectedCount)));
    const joinPolicy: JoinGroupPolicy = input.joinPolicy === "fail_fast" ? "fail_fast" : "all_settled";
    const now = input.now ?? Date.now();
    return this.sqlite.transaction(() => {
      const existing = this.getGroup(groupId);
      if (existing && input.forNewSpawn && existing.status !== "open") {
        this.sqlite.db
          .query(
            `UPDATE join_groups
             SET project_id = ?, expected_count = ?, join_policy = ?, status = 'open',
                 settled_members_json = '[]', created_at = ?, settled_at = NULL
             WHERE group_id = ?`,
          )
          .run(input.projectId, expectedCount, joinPolicy, now, groupId);
        return this.getGroup(groupId)!;
      }
      this.sqlite.db
        .query(
          `INSERT INTO join_groups (
             group_id, project_id, expected_count, join_policy, status, settled_members_json, created_at, settled_at
           ) VALUES (?, ?, ?, ?, 'open', '[]', ?, NULL)
           ON CONFLICT(group_id) DO UPDATE SET
             expected_count = MAX(join_groups.expected_count, excluded.expected_count)`,
        )
        .run(groupId, input.projectId, expectedCount, joinPolicy, now);
      return this.getGroup(groupId)!;
    });
  }

  public getGroup(groupId: string): JoinGroupRecord | null {
    const row = this.sqlite.db
      .query("SELECT * FROM join_groups WHERE group_id = ?")
      .get(groupId) as JoinGroupRow | null;
    return row ? this.mapRow(row) : null;
  }

  public removeMember(groupId: string, subAgentId: string): void {
    const grp = this.getGroup(groupId);
    if (!grp || grp.status !== "open") return;
    const filtered = grp.settledMembers.filter((m) => m.subAgentId !== subAgentId);
    if (filtered.length === grp.settledMembers.length) return;
    this.sqlite.db
      .query("UPDATE join_groups SET settled_members_json = ? WHERE group_id = ?")
      .run(JSON.stringify(filtered), groupId);
  }

  /**
   * Handles terminal member removal (`discard` / `archive`) so an open `joinGroup` can NEVER
   * deadlock waiting for a vanished sibling:
   * - Removes the member from `settledMembers` if present and decrements `expectedCount` by 1.
   * - If `nextExpected <= 0` (no remaining live members), closes the group cleanly without waking.
   * - If remaining already-settled siblings now meet `nextExpected`, immediately releases the barrier
   *   and returns the aggregated `JoinSettlementOutcome` for Auto-Wake dispatch.
   */
  public handleMemberRemoved(input: {
    groupId: string;
    subAgentId: string;
    now?: number;
  }): JoinSettlementOutcome | null {
    const groupId = input.groupId.trim();
    if (!groupId) return null;
    const now = input.now ?? Date.now();
    return this.sqlite.transaction(() => {
      const grp = this.getGroup(groupId);
      if (!grp || grp.status !== "open") return null;

      const nextMembers = grp.settledMembers.filter((m) => m.subAgentId !== input.subAgentId);
      const nextExpected = Math.max(0, grp.expectedCount - 1);

      if (nextExpected === 0 || (nextMembers.length === 0 && nextExpected <= 0)) {
        this.sqlite.db
          .query(
            "UPDATE join_groups SET status = 'settled', expected_count = 0, settled_members_json = '[]', settled_at = ? WHERE group_id = ?",
          )
          .run(now, grp.groupId);
        return null;
      }

      if (nextMembers.length >= nextExpected) {
        this.sqlite.db
          .query(
            "UPDATE join_groups SET status = 'settled', expected_count = ?, settled_members_json = ?, settled_at = ? WHERE group_id = ?",
          )
          .run(nextExpected, JSON.stringify(nextMembers), now, grp.groupId);
        return {
          released: true as const,
          groupId: grp.groupId,
          settledCount: nextMembers.length,
          expectedCount: nextExpected,
          joinPolicy: grp.joinPolicy,
          triggeredFailFast: false,
          items: nextMembers,
        };
      }

      this.sqlite.db
        .query(
          "UPDATE join_groups SET expected_count = ?, settled_members_json = ? WHERE group_id = ?",
        )
        .run(nextExpected, JSON.stringify(nextMembers), grp.groupId);
      return {
        released: false as const,
        groupId: grp.groupId,
        settledCount: nextMembers.length,
        expectedCount: nextExpected,
        joinPolicy: grp.joinPolicy,
      };
    });
  }

  /**
   * Idempotently records one member's settlement in the join group.
   * Returns `{ released: false }` while buffering, or `{ released: true, items }` once the barrier trips.
   */
  public recordMemberSettled(input: {
    groupId: string;
    projectId: string;
    expectedCount: number;
    joinPolicy?: JoinGroupPolicy;
    item: PendingAnnaWakeItem;
    now?: number;
  }): JoinSettlementOutcome {
    const now = input.now ?? Date.now();
    return this.sqlite.transaction(() => {
      const grp = this.registerOrEnsureGroup({
        groupId: input.groupId,
        projectId: input.projectId,
        expectedCount: input.expectedCount,
        joinPolicy: input.joinPolicy,
        now,
      });

      // If group was already released earlier (e.g., after fail_fast), pass late arrivals straight through.
      if (grp.status !== "open") {
        return {
          released: true as const,
          groupId: grp.groupId,
          settledCount: grp.settledMembers.length + 1,
          expectedCount: grp.expectedCount,
          joinPolicy: grp.joinPolicy,
          triggeredFailFast: false,
          items: [input.item],
        };
      }

      // Idempotent upsert by subAgentId
      const byId = new Map<string, PendingAnnaWakeItem>();
      for (const existing of grp.settledMembers) {
        byId.set(existing.subAgentId, existing);
      }
      byId.set(input.item.subAgentId, input.item);
      const nextMembers = Array.from(byId.values());

      const isFailureSignal =
        input.item.kind === "failed" ||
        input.item.kind === "blocked" ||
        input.item.verifyPassed === false;
      const triggeredFailFast = grp.joinPolicy === "fail_fast" && isFailureSignal;
      const reachedExpected = nextMembers.length >= grp.expectedCount;

      if (triggeredFailFast || reachedExpected) {
        const nextStatus = triggeredFailFast ? "failed_fast" : "settled";
        this.sqlite.db
          .query(
            "UPDATE join_groups SET status = ?, settled_members_json = ?, settled_at = ? WHERE group_id = ?",
          )
          .run(nextStatus, JSON.stringify(nextMembers), now, grp.groupId);
        return {
          released: true as const,
          groupId: grp.groupId,
          settledCount: nextMembers.length,
          expectedCount: grp.expectedCount,
          joinPolicy: grp.joinPolicy,
          triggeredFailFast,
          items: nextMembers,
        };
      }

      this.sqlite.db
        .query("UPDATE join_groups SET settled_members_json = ? WHERE group_id = ?")
        .run(JSON.stringify(nextMembers), grp.groupId);

      return {
        released: false as const,
        groupId: grp.groupId,
        settledCount: nextMembers.length,
        expectedCount: grp.expectedCount,
        joinPolicy: grp.joinPolicy,
      };
    });
  }
}
