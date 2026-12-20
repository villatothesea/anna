/**
 * Wave 2 N-P0-2 & N-P0-3 (Second Half):
 * Durable Cross-Agent Collaboration Bus & Cross-Host Federated Dispatch Service.
 *
 * Key distributed-systems invariants:
 * 1. SQLite single source of truth (`collab_runs`, `collab_dispatches`, `collab_deliveries`,
 *    `collab_questions`, `collab_federation`) — survives `annad` hot restarts with zero data loss.
 * 2. `consumer_generation` split-brain fencing token: stale consumers attempting `ackDelivery`
 *    with an outdated generation are rejected with `STALE_CONSUMER_GENERATION`.
 * 3. `maxNestingDepth` hard guardrail (default = 1): ANNA Global can dispatch Bots/Workers,
 *    but Bots cannot recursively spawn nested sub-bots (prevents runaway quota burn).
 * 4. Consecutive failure circuit breaker (3 consecutive failures trips the Run — zero infinite
 *    server-side Worker+Verifier retry loops).
 * 5. Strict FIFO Delivery ACK + Idle-Edge Pointer Delivery (never interrupts an active turn).
 * 6. Durable `ask --resume <message_id>` blocking Q&A across restarts.
 * 7. Cross-host Federated Dispatch (`targetHostId` -> `dispatch:<id>` logical address) with
 *    monotonic sequence ACK checkpointing (`lastAckedSeq`).
 */
import {
  AnnaRpcError,
  evaluateRpcAccess,
  JSON_RPC_ERRORS,
  type CollabDeliveryDTO,
  type CollabDeliveryKind,
  type CollabDispatchDTO,
  type CollabDispatchEffectsDTO,
  type CollabDispatchStatus,
  type CollabFederationDTO,
  type CollabMailboxPointerDTO,
  type CollabQuestionDTO,
  type CollabQuestionStatus,
  type CollabResidualResourceDTO,
  type CollabRunDTO,
  type CollabRunMode,
  type CollabRunStatus,
  type RpcPrincipal,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import { assertProjectTeamMemberAllowed } from "./role-routing.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import { safeJsonParse, uuidv7 } from "../utils/id.ts";

export const MAX_CONSECUTIVE_RUN_FAILURES = 3;

interface RunRow {
  id: string;
  project_id: string;
  title: string;
  mode: CollabRunMode;
  status: CollabRunStatus;
  consumer_generation: number;
  max_nesting_depth: number;
  consecutive_failures: number;
  created_at: number;
  updated_at: number;
}

interface DispatchRow {
  id: string;
  run_id: string;
  project_id: string;
  parent_dispatch_id: string | null;
  origin_slot_id: string | null;
  nesting_depth: number;
  target_sub_agent_id: string | null;
  profile_id: string | null;
  target_host_id: string | null;
  depends_on_json: string;
  task_title: string;
  prompt_md: string;
  status: CollabDispatchStatus;
  effects_json: string | null;
  residual_resources_json: string;
  attempt_count: number;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

interface DeliveryRow {
  seq_no: number;
  id: string;
  run_id: string;
  dispatch_id: string;
  recipient_slot_id: string;
  kind: CollabDeliveryKind;
  payload_summary: string;
  payload_json: string;
  consumer_generation: number;
  acked_at: number | null;
  acked_by: string | null;
  created_at: number;
}

interface QuestionRow {
  id: string;
  run_id: string;
  dispatch_id: string;
  sub_agent_id: string | null;
  message_id: string;
  question_md: string;
  options_json: string;
  status: CollabQuestionStatus;
  answer_text: string | null;
  answered_by: string | null;
  answered_at: number | null;
  resumed_at: number | null;
  created_at: number;
  updated_at: number;
}

interface FederationRow {
  id: string;
  dispatch_id: string;
  run_id: string;
  logical_address: string;
  source_host_id: string;
  target_host_id: string;
  remote_sub_agent_id: string | null;
  last_acked_seq: number;
  remote_status: string;
  last_sync_at: number;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

export interface CollabFederationTransport {
  getLocalHostId: () => string;
  sendFederatedDispatch: (input: {
    targetHostId: string;
    logicalAddress: string;
    sourceHostId: string;
    projectId: string;
    runId: string;
    dispatchId: string;
    taskTitle: string;
    promptMd: string;
    profileId?: string | null;
  }) => Promise<{ accepted: boolean; ackSeq: number; remoteSubAgentId: string | null }>;
}

function mapRun(row: RunRow): CollabRunDTO {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    mode: row.mode,
    status: row.status,
    consumerGeneration: row.consumer_generation,
    maxNestingDepth: row.max_nesting_depth,
    consecutiveFailures: row.consecutive_failures,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapDispatch(row: DispatchRow): CollabDispatchDTO {
  return {
    id: row.id,
    runId: row.run_id,
    projectId: row.project_id,
    parentDispatchId: row.parent_dispatch_id,
    originSlotId: row.origin_slot_id,
    nestingDepth: row.nesting_depth,
    targetSubAgentId: row.target_sub_agent_id,
    profileId: row.profile_id,
    targetHostId: row.target_host_id,
    dependsOnDispatchIds: safeJsonParse<string[]>(row.depends_on_json, []),
    taskTitle: row.task_title,
    promptMd: row.prompt_md,
    status: row.status,
    effects: row.effects_json
      ? safeJsonParse<CollabDispatchEffectsDTO | null>(row.effects_json, null)
      : null,
    residualResources: safeJsonParse<CollabResidualResourceDTO[]>(row.residual_resources_json, []),
    attemptCount: row.attempt_count,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapDelivery(row: DeliveryRow): CollabDeliveryDTO {
  return {
    id: row.id,
    seqNo: row.seq_no,
    runId: row.run_id,
    dispatchId: row.dispatch_id,
    recipientSlotId: row.recipient_slot_id,
    kind: row.kind,
    payloadSummary: row.payload_summary,
    payload: safeJsonParse<Record<string, unknown>>(row.payload_json, {}),
    consumerGeneration: row.consumer_generation,
    ackedAt: row.acked_at,
    ackedBy: row.acked_by,
    createdAt: row.created_at,
  };
}

function mapQuestion(row: QuestionRow): CollabQuestionDTO {
  return {
    id: row.id,
    runId: row.run_id,
    dispatchId: row.dispatch_id,
    subAgentId: row.sub_agent_id,
    messageId: row.message_id,
    questionMd: row.question_md,
    options: safeJsonParse<string[]>(row.options_json, []),
    status: row.status,
    answerText: row.answer_text,
    answeredBy: row.answered_by,
    answeredAt: row.answered_at,
    resumedAt: row.resumed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapFederation(row: FederationRow): CollabFederationDTO {
  return {
    id: row.id,
    dispatchId: row.dispatch_id,
    runId: row.run_id,
    logicalAddress: row.logical_address,
    sourceHostId: row.source_host_id,
    targetHostId: row.target_host_id,
    remoteSubAgentId: row.remote_sub_agent_id,
    lastAckedSeq: row.last_acked_seq,
    remoteStatus: row.remote_status,
    lastSyncAt: row.last_sync_at,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface CollabLocalExecutor {
  /**
   * Executes a ready local dispatch by messaging its bound `targetSubAgentId` or spawning
   * & starting a real Worker slot. Returns `{ subAgentId, started }`.
   */
  executeLocalDispatch: (
    dispatch: CollabDispatchDTO,
  ) => Promise<{ subAgentId: string; started?: boolean } | null>;
}

export class CollabBusService {
  private readonly sqlite: AnnaSqlite;
  private readonly repos?: Pick<Repositories, "projects" | "roleProfiles" | "agentProfiles" | "subAgents">;
  private readonly journal?: EventJournal;
  private readonly federationTransport?: CollabFederationTransport;
  private localExecutor?: CollabLocalExecutor;
  private readonly inFlightLaunches = new Map<string, Promise<void>>();

  constructor(deps: {
    sqlite: AnnaSqlite;
    repos?: Pick<Repositories, "projects" | "roleProfiles" | "agentProfiles" | "subAgents">;
    journal?: EventJournal;
    federationTransport?: CollabFederationTransport;
    localExecutor?: CollabLocalExecutor;
  }) {
    this.sqlite = deps.sqlite;
    this.repos = deps.repos;
    this.journal = deps.journal;
    this.federationTransport = deps.federationTransport;
    this.localExecutor = deps.localExecutor;
  }

  public setLocalExecutor(executor: CollabLocalExecutor | undefined): void {
    this.localExecutor = executor;
  }

  public findActiveDispatchBySubAgentId(subAgentId: string): CollabDispatchDTO | null {
    const row = this.sqlite.db
      .query(
        `SELECT * FROM collab_dispatches
         WHERE target_sub_agent_id = ? AND status IN ('dispatched', 'running', 'waiting_question')
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(subAgentId) as DispatchRow | null;
    return row ? mapDispatch(row) : null;
  }

  // ---- Runs & Split-Brain Generation Fencing ----

  public createRun(input: {
    projectId: string;
    title: string;
    mode?: CollabRunMode;
    maxNestingDepth?: number;
  }): CollabRunDTO {
    const now = Date.now();
    const id = uuidv7("run");
    const mode: CollabRunMode = input.mode ?? "supervised";
    const maxNestingDepth = Math.max(1, Math.min(4, Math.floor(input.maxNestingDepth ?? 1)));
    this.sqlite.db
      .query(
        `INSERT INTO collab_runs (
          id, project_id, title, mode, status, consumer_generation,
          max_nesting_depth, consecutive_failures, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'active', 1, ?, 0, ?, ?)`,
      )
      .run(id, input.projectId, input.title.trim(), mode, maxNestingDepth, now, now);
    return this.getRun(id)!;
  }

  public getRun(runId: string): CollabRunDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM collab_runs WHERE id = ?")
      .get(runId) as RunRow | null;
    return row ? mapRun(row) : null;
  }

  public listRuns(filter?: { projectId?: string; status?: CollabRunStatus }): CollabRunDTO[] {
    if (filter?.projectId && filter?.status) {
      return (
        this.sqlite.db
          .query(
            "SELECT * FROM collab_runs WHERE project_id = ? AND status = ? ORDER BY updated_at DESC",
          )
          .all(filter.projectId, filter.status) as RunRow[]
      ).map(mapRun);
    }
    if (filter?.projectId) {
      return (
        this.sqlite.db
          .query("SELECT * FROM collab_runs WHERE project_id = ? ORDER BY updated_at DESC")
          .all(filter.projectId) as RunRow[]
      ).map(mapRun);
    }
    if (filter?.status) {
      return (
        this.sqlite.db
          .query("SELECT * FROM collab_runs WHERE status = ? ORDER BY updated_at DESC")
          .all(filter.status) as RunRow[]
      ).map(mapRun);
    }
    return (
      this.sqlite.db.query("SELECT * FROM collab_runs ORDER BY updated_at DESC").all() as RunRow[]
    ).map(mapRun);
  }

  /**
   * Atomically advances `consumer_generation`, immediately fencing out any older consumer
   * instance (split-brain protection across restarts or concurrent orchestrators).
   */
  public claimRunGeneration(runId: string): { run: CollabRunDTO; consumerGeneration: number } {
    const existing = this.getRun(runId);
    if (!existing) {
      throw new AnnaRpcError("NOT_FOUND", `Collab run not found: ${runId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const now = Date.now();
    this.sqlite.db
      .query(
        `UPDATE collab_runs
         SET consumer_generation = consumer_generation + 1, updated_at = ?
         WHERE id = ?`,
      )
      .run(now, runId);
    const updated = this.getRun(runId)!;
    return { run: updated, consumerGeneration: updated.consumerGeneration };
  }

  // ---- Dispatches, Nesting Depth Guardrail, DAG Dependencies & Cross-Host Federation ----

  public getDispatch(dispatchId: string): CollabDispatchDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM collab_dispatches WHERE id = ?")
      .get(dispatchId) as DispatchRow | null;
    return row ? mapDispatch(row) : null;
  }

  public listDispatches(runId: string): CollabDispatchDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM collab_dispatches WHERE run_id = ? ORDER BY created_at ASC")
      .all(runId) as DispatchRow[];
    return rows.map(mapDispatch);
  }

  public async createDispatch(
    input: {
      runId: string;
      taskTitle: string;
      promptMd: string;
      parentDispatchId?: string | null;
      originSlotId?: string | null;
      targetSubAgentId?: string | null;
      profileId?: string | null;
      targetHostId?: string | null;
      dependsOnDispatchIds?: string[];
    },
    principal?: RpcPrincipal,
  ): Promise<{
    dispatch: CollabDispatchDTO;
    federation: CollabFederationDTO | null;
    blockedByDependencies: boolean;
  }> {
    const run = this.getRun(input.runId);
    if (!run) {
      throw new AnnaRpcError("NOT_FOUND", `Collab run not found: ${input.runId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (run.status !== "active") {
      throw new AnnaRpcError(
        "CONFLICT",
        `Collab run '${run.id}' is in terminal status '${run.status}' (consecutiveFailures=${run.consecutiveFailures})`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    // 0. C-122: Hard project team whitelist guardrail on CollabBus dispatches
    if (this.repos) {
      const project = this.repos.projects.getById(run.projectId);
      if (project?.activeTeamId) {
        let targetRoleId: string | null = null;
        let targetProfileId: string | null = input.profileId?.trim() || null;
        if (!targetProfileId && input.targetSubAgentId) {
          const boundSa = this.repos.subAgents.getById(input.targetSubAgentId);
          targetRoleId = boundSa?.roleId ?? null;
          targetProfileId = boundSa?.profileId ?? null;
        }
        assertProjectTeamMemberAllowed({
          repos: this.repos,
          project,
          roleId: targetRoleId,
          profileId: targetProfileId,
        });
      }
    }

    // 1. Compute nesting depth along parent lineage & enforce `maxNestingDepth` hard guardrail.
    // P0-11: Server-side principal enforcement — an authenticated `bot_worker` can NEVER spoof depth=1
    // by omitting `parentDispatchId` / `originSlotId`!
    let nestingDepth = 1;
    if (input.parentDispatchId) {
      const parent = this.getDispatch(input.parentDispatchId);
      if (!parent) {
        throw new AnnaRpcError(
          "NOT_FOUND",
          `Parent dispatch not found: ${input.parentDispatchId}`,
          JSON_RPC_ERRORS.NOT_FOUND,
        );
      }
      nestingDepth = parent.nestingDepth + 1;
    } else if (
      principal?.role === "bot_worker" ||
      (input.originSlotId && input.originSlotId !== "anna:global")
    ) {
      // A worker/bot slot attempting to spawn a nested dispatch ALWAYS counts as at least depth 2
      nestingDepth = 2;
    }

    if (nestingDepth > run.maxNestingDepth) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        `Nesting depth guardrail exceeded: depth=${nestingDepth} > maxNestingDepth=${run.maxNestingDepth} (bots cannot recursively spawn sub-bots)`,
        JSON_RPC_ERRORS.FORBIDDEN,
        { code: "NESTING_DEPTH_EXCEEDED", nestingDepth, maxNestingDepth: run.maxNestingDepth },
      );
    }

    // 2. Check DAG dependencies
    const depIds = [...new Set((input.dependsOnDispatchIds ?? []).filter(Boolean))];
    let blockedByDependencies = false;
    for (const depId of depIds) {
      const dep = this.getDispatch(depId);
      if (!dep || dep.runId !== run.id) {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          `Dependency dispatch '${depId}' not found in run '${run.id}'`,
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
      if (dep.status !== "completed") {
        blockedByDependencies = true;
      }
    }

    // 3. Validate RBAC before cross-host federated dispatch
    const localHostId = this.federationTransport?.getLocalHostId() ?? "local";
    const targetHostId = input.targetHostId?.trim() || null;
    const isFederated = Boolean(targetHostId && targetHostId !== localHostId);
    if (isFederated && principal) {
      const access = evaluateRpcAccess("bus.federationReceive", principal);
      if (!access.allowed) {
        throw new AnnaRpcError(
          "FORBIDDEN",
          access.reason ?? "Caller lacks federation:execute permission for cross-host dispatch",
          JSON_RPC_ERRORS.FORBIDDEN,
        );
      }
    }

    const now = Date.now();
    const id = uuidv7("disp");
    const initialStatus: CollabDispatchStatus = blockedByDependencies ? "pending" : "dispatched";

    this.sqlite.db
      .query(
        `INSERT INTO collab_dispatches (
          id, run_id, project_id, parent_dispatch_id, origin_slot_id, nesting_depth,
          target_sub_agent_id, profile_id, target_host_id, depends_on_json,
          task_title, prompt_md, status, effects_json, residual_resources_json,
          attempt_count, error_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', 1, NULL, ?, ?)`,
      )
      .run(
        id,
        run.id,
        run.projectId,
        input.parentDispatchId ?? null,
        input.originSlotId ?? "anna:global",
        nestingDepth,
        input.targetSubAgentId ?? null,
        input.profileId ?? null,
        targetHostId,
        JSON.stringify(depIds),
        input.taskTitle.trim(),
        input.promptMd,
        initialStatus,
        now,
        now,
      );

    let federation: CollabFederationDTO | null = null;
    if (isFederated && targetHostId) {
      const fedId = uuidv7("fed");
      const logicalAddress = `dispatch:${id}`;
      this.sqlite.db
        .query(
          `INSERT INTO collab_federation (
            id, dispatch_id, run_id, logical_address, source_host_id, target_host_id,
            remote_sub_agent_id, last_acked_seq, remote_status, last_sync_at,
            error_message, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?, ?)`,
        )
        .run(
          fedId,
          id,
          run.id,
          logicalAddress,
          localHostId,
          targetHostId,
          blockedByDependencies ? "pending_deps" : "dispatched",
          now,
          now,
          now,
        );

      if (!blockedByDependencies && this.federationTransport) {
        try {
          const sent = await this.federationTransport.sendFederatedDispatch({
            targetHostId,
            logicalAddress,
            sourceHostId: localHostId,
            projectId: run.projectId,
            runId: run.id,
            dispatchId: id,
            taskTitle: input.taskTitle.trim(),
            promptMd: input.promptMd,
            profileId: input.profileId ?? null,
          });
          this.sqlite.db
            .query(
              `UPDATE collab_federation
               SET remote_sub_agent_id = ?, last_acked_seq = MAX(last_acked_seq, ?),
                   remote_status = ?, last_sync_at = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(
              sent.remoteSubAgentId,
              sent.ackSeq,
              sent.accepted ? "running" : "rejected",
              Date.now(),
              Date.now(),
              fedId,
            );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.sqlite.db
            .query(
              `UPDATE collab_federation
               SET remote_status = 'relay_queued', error_message = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(msg, Date.now(), fedId);
        }
      }
      federation = this.getFederationByAddress(logicalAddress);
    }

    if (!isFederated && !blockedByDependencies && this.localExecutor) {
      await this.launchLocalDispatch(id);
    }

    return {
      dispatch: this.getDispatch(id)!,
      federation,
      blockedByDependencies,
    };
  }

  /**
   * R2-P0-07: Launches a ready local dispatch via `localExecutor` (deduplicated via `inFlightLaunches`)
   * and marks `status = 'running'` ONLY when execution actually started.
   */
  public launchLocalDispatch(dispatchId: string): Promise<void> {
    const existingPromise = this.inFlightLaunches.get(dispatchId);
    if (existingPromise) return existingPromise;
    const p = (async () => {
      if (!this.localExecutor) return;
      const target = this.getDispatch(dispatchId);
      if (!target || target.status !== "dispatched") return;
      try {
        const execRes = await this.localExecutor.executeLocalDispatch(target);
        if (execRes?.subAgentId) {
          const nextStatus = execRes.started === false ? "dispatched" : "running";
          this.sqlite.db
            .query(
              `UPDATE collab_dispatches
               SET target_sub_agent_id = ?, status = ?, updated_at = ?
               WHERE id = ? AND status = 'dispatched'`,
            )
            .run(execRes.subAgentId, nextStatus, Date.now(), dispatchId);
        }
      } catch {
        // Non-fatal: dispatch remains recorded as `dispatched` in SQLite for explicit execution/retry
      }
    })().finally(() => {
      this.inFlightLaunches.delete(dispatchId);
    });
    this.inFlightLaunches.set(dispatchId, p);
    return p;
  }

  /** Awaits launch of all newly unlocked local DAG dispatches (used by async RPC handler `bus.completeDispatch`). */
  public async launchUnlockedDispatches(dispatchIds: readonly string[]): Promise<void> {
    if (!this.localExecutor || dispatchIds.length === 0) return;
    const tasks: Promise<void>[] = [];
    for (const unlockedId of dispatchIds) {
      const unlocked = this.getDispatch(unlockedId);
      if (unlocked && !unlocked.targetHostId) {
        tasks.push(this.launchLocalDispatch(unlockedId));
      }
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  }

  public completeDispatch(input: {
    dispatchId: string;
    summary?: string;
    changedFiles?: string[];
    verifyPassed?: boolean | null;
    artifacts?: string[];
    residualResources?: CollabResidualResourceDTO[];
    expectedConsumerGeneration?: number;
  }): {
    dispatch: CollabDispatchDTO;
    delivery: CollabDeliveryDTO;
    unlockedDispatchIds: string[];
  } {
    const result = this.sqlite.transaction(() => {
      const existing = this.getDispatch(input.dispatchId);
      if (!existing) {
        throw new AnnaRpcError("NOT_FOUND", `Dispatch not found: ${input.dispatchId}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      const run = this.getRun(existing.runId)!;
      if (
        input.expectedConsumerGeneration !== undefined &&
        input.expectedConsumerGeneration !== run.consumerGeneration
      ) {
        throw new AnnaRpcError(
          "CONFLICT",
          `Stale consumer_generation (${input.expectedConsumerGeneration}) fenced by active generation (${run.consumerGeneration})`,
          JSON_RPC_ERRORS.CONFLICT,
          { code: "STALE_CONSUMER_GENERATION" },
        );
      }
      if (existing.status === "failed") {
        throw new AnnaRpcError(
          "CONFLICT",
          `Cannot complete already-failed dispatch '${existing.id}'`,
          JSON_RPC_ERRORS.CONFLICT,
        );
      }
      if (existing.status === "completed") {
        const existingDelivery = this.sqlite.db
          .query(
            "SELECT * FROM collab_deliveries WHERE dispatch_id = ? AND kind = 'dispatch_completed' ORDER BY seq_no DESC LIMIT 1",
          )
          .get(existing.id) as DeliveryRow | null;
        if (existingDelivery) {
          return {
            dispatch: existing,
            delivery: mapDelivery(existingDelivery),
            unlockedDispatchIds: [] as string[],
          };
        }
      }
      const now = Date.now();
      const effects: CollabDispatchEffectsDTO = {
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.changedFiles ? { changedFiles: input.changedFiles } : {}),
        ...(input.verifyPassed !== undefined ? { verifyPassed: input.verifyPassed } : {}),
        ...(input.artifacts ? { artifacts: input.artifacts } : {}),
      };
      const residuals = input.residualResources ?? [];

      this.sqlite.db
        .query(
          `UPDATE collab_dispatches
           SET status = 'completed', effects_json = ?, residual_resources_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(JSON.stringify(effects), JSON.stringify(residuals), now, existing.id);

      // Reset consecutive failures on clean completion
      this.sqlite.db
        .query("UPDATE collab_runs SET consecutive_failures = 0, updated_at = ? WHERE id = ?")
        .run(now, run.id);

      // Enqueue FIFO delivery (even in handoff mode, single concise completion receipt; zero polling)
      const delivery = this.enqueueDelivery({
        runId: run.id,
        dispatchId: existing.id,
        recipientSlotId: existing.originSlotId ?? "anna:global",
        kind: "dispatch_completed",
        payloadSummary: input.summary?.trim() || `Dispatch '${existing.taskTitle}' completed`,
        payload: {
          dispatchId: existing.id,
          taskTitle: existing.taskTitle,
          effects,
          residualResources: residuals,
          mode: run.mode,
        },
        consumerGeneration: run.consumerGeneration,
      });

      // Unlock downstream pending DAG dispatches whose dependencies are all completed
      const siblings = this.listDispatches(run.id);
      const completedSet = new Set(siblings.filter((d) => d.status === "completed").map((d) => d.id));
      const unlockedDispatchIds: string[] = [];
      for (const candidate of siblings) {
        if (candidate.status !== "pending" || candidate.dependsOnDispatchIds.length === 0) continue;
        if (candidate.dependsOnDispatchIds.every((dep) => completedSet.has(dep))) {
          this.sqlite.db
            .query("UPDATE collab_dispatches SET status = 'dispatched', updated_at = ? WHERE id = ?")
            .run(now, candidate.id);
          unlockedDispatchIds.push(candidate.id);
        }
      }

      return {
        dispatch: this.getDispatch(existing.id)!,
        delivery,
        unlockedDispatchIds,
      };
    });

    // R2-P0-07: Automatically trigger local execution for unlocked downstream DAG dispatches!
    if (result.unlockedDispatchIds.length > 0 && this.localExecutor) {
      for (const unlockedId of result.unlockedDispatchIds) {
        const unlocked = this.getDispatch(unlockedId);
        if (unlocked && !unlocked.targetHostId) {
          void this.launchLocalDispatch(unlockedId);
        }
      }
    }

    return result;
  }

  public failDispatch(input: {
    dispatchId: string;
    errorMessage: string;
    expectedConsumerGeneration?: number;
  }): {
    dispatch: CollabDispatchDTO;
    delivery: CollabDeliveryDTO;
    runCircuitBroken: boolean;
  } {
    return this.sqlite.transaction(() => {
      const existing = this.getDispatch(input.dispatchId);
      if (!existing) {
        throw new AnnaRpcError("NOT_FOUND", `Dispatch not found: ${input.dispatchId}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      const run = this.getRun(existing.runId)!;
      if (
        input.expectedConsumerGeneration !== undefined &&
        input.expectedConsumerGeneration !== run.consumerGeneration
      ) {
        throw new AnnaRpcError(
          "CONFLICT",
          `Stale consumer_generation (${input.expectedConsumerGeneration}) fenced by active generation (${run.consumerGeneration})`,
          JSON_RPC_ERRORS.CONFLICT,
          { code: "STALE_CONSUMER_GENERATION" },
        );
      }
      if (existing.status === "completed") {
        throw new AnnaRpcError(
          "CONFLICT",
          `Cannot fail already-completed dispatch '${existing.id}'`,
          JSON_RPC_ERRORS.CONFLICT,
        );
      }
      // P1-09: Duplicate failDispatch on an already-failed dispatch is idempotent (never double-increments breaker!)
      if (existing.status === "failed") {
        const existingDelivery = this.sqlite.db
          .query(
            "SELECT * FROM collab_deliveries WHERE dispatch_id = ? AND kind = 'dispatch_failed' ORDER BY seq_no DESC LIMIT 1",
          )
          .get(existing.id) as DeliveryRow | null;
        if (existingDelivery) {
          return {
            dispatch: existing,
            delivery: mapDelivery(existingDelivery),
            runCircuitBroken: run.status === "failed" || run.consecutiveFailures >= MAX_CONSECUTIVE_RUN_FAILURES,
          };
        }
      }
      const now = Date.now();
      const nextFailures = run.consecutiveFailures + 1;
      const circuitBroken = nextFailures >= MAX_CONSECUTIVE_RUN_FAILURES;

      this.sqlite.db
        .query(
          `UPDATE collab_dispatches
           SET status = 'failed', error_message = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.errorMessage, now, existing.id);

      this.sqlite.db
        .query(
          `UPDATE collab_runs
           SET consecutive_failures = ?, status = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextFailures, circuitBroken ? "failed" : run.status, now, run.id);

      const delivery = this.enqueueDelivery({
        runId: run.id,
        dispatchId: existing.id,
        recipientSlotId: existing.originSlotId ?? "anna:global",
        kind: "dispatch_failed",
        payloadSummary: circuitBroken
          ? `Run circuit-broken after ${nextFailures} consecutive failures: ${input.errorMessage}`
          : `Dispatch '${existing.taskTitle}' failed (${nextFailures}/${MAX_CONSECUTIVE_RUN_FAILURES}): ${input.errorMessage}`,
        payload: {
          dispatchId: existing.id,
          errorMessage: input.errorMessage,
          consecutiveFailures: nextFailures,
          circuitBroken,
        },
        consumerGeneration: run.consumerGeneration,
      });

      return {
        dispatch: this.getDispatch(existing.id)!,
        delivery,
        runCircuitBroken: circuitBroken,
      };
    });
  }

  // ---- FIFO Deliveries, Generation-Fenced ACK & Idle-Edge Mailbox Pointers ----

  private enqueueDelivery(input: {
    runId: string;
    dispatchId: string;
    recipientSlotId: string;
    kind: CollabDeliveryKind;
    payloadSummary: string;
    payload: Record<string, unknown>;
    consumerGeneration: number;
  }): CollabDeliveryDTO {
    const id = uuidv7("dlv");
    const now = Date.now();
    this.sqlite.db
      .query(
        `INSERT INTO collab_deliveries (
          id, run_id, dispatch_id, recipient_slot_id, kind,
          payload_summary, payload_json, consumer_generation, acked_at, acked_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        id,
        input.runId,
        input.dispatchId,
        input.recipientSlotId,
        input.kind,
        input.payloadSummary.slice(0, 400),
        JSON.stringify(input.payload),
        input.consumerGeneration,
        now,
      );
    const row = this.sqlite.db
      .query("SELECT * FROM collab_deliveries WHERE id = ?")
      .get(id) as DeliveryRow;
    return mapDelivery(row);
  }

  public checkDeliveries(filter?: {
    runId?: string;
    recipientSlotId?: string;
    includeAcked?: boolean;
    limit?: number;
  }): CollabDeliveryDTO[] {
    const limit = Math.max(1, Math.min(100, Math.floor(filter?.limit ?? 50)));
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.runId) {
      clauses.push("run_id = ?");
      params.push(filter.runId);
    }
    if (filter?.recipientSlotId) {
      clauses.push("recipient_slot_id = ?");
      params.push(filter.recipientSlotId);
    }
    if (!filter?.includeAcked) {
      clauses.push("acked_at IS NULL");
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.sqlite.db
      .query(`SELECT * FROM collab_deliveries ${where} ORDER BY seq_no ASC LIMIT ?`)
      .all(...(params as [string]), limit) as DeliveryRow[];
    return rows.map(mapDelivery);
  }

  /**
   * Explicitly acknowledges a FIFO delivery while enforcing `consumer_generation` fencing.
   * Re-ACKing an already acknowledged delivery with valid generation is idempotent.
   */
  public ackDelivery(input: {
    deliveryId: string;
    consumerGeneration: number;
    ackedBy?: string;
  }): CollabDeliveryDTO {
    return this.sqlite.transaction(() => {
      const row = this.sqlite.db
        .query("SELECT * FROM collab_deliveries WHERE id = ?")
        .get(input.deliveryId) as DeliveryRow | null;
      if (!row) {
        throw new AnnaRpcError("NOT_FOUND", `Delivery not found: ${input.deliveryId}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      const run = this.getRun(row.run_id);
      if (!run) {
        throw new AnnaRpcError("NOT_FOUND", `Collab run not found: ${row.run_id}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      if (input.consumerGeneration !== run.consumerGeneration) {
        throw new AnnaRpcError(
          "CONFLICT",
          `Stale consumer_generation (${input.consumerGeneration}) fenced by active generation (${run.consumerGeneration})`,
          JSON_RPC_ERRORS.CONFLICT,
          {
            code: "STALE_CONSUMER_GENERATION",
            providedGeneration: input.consumerGeneration,
            activeGeneration: run.consumerGeneration,
          },
        );
      }
      if (row.acked_at === null) {
        // P0-11: Strict FIFO head-of-queue ACK — cannot skip ahead past earlier unacked deliveries in the same run/slot!
        const head = this.sqlite.db
          .query(
            `SELECT id, seq_no FROM collab_deliveries
             WHERE run_id = ? AND recipient_slot_id = ? AND acked_at IS NULL
             ORDER BY seq_no ASC LIMIT 1`,
          )
          .get(row.run_id, row.recipient_slot_id) as { id: string; seq_no: number } | null;
        if (head && head.seq_no < row.seq_no) {
          throw new AnnaRpcError(
            "CONFLICT",
            `Strict FIFO violation: delivery '${row.id}' (seq=${row.seq_no}) cannot be ACKed before head delivery '${head.id}' (seq=${head.seq_no})`,
            JSON_RPC_ERRORS.CONFLICT,
            {
              code: "FIFO_OUT_OF_ORDER",
              expectedHeadDeliveryId: head.id,
              expectedHeadSeqNo: head.seq_no,
              providedSeqNo: row.seq_no,
            },
          );
        }
        this.sqlite.db
          .query("UPDATE collab_deliveries SET acked_at = ?, acked_by = ? WHERE id = ?")
          .run(Date.now(), input.ackedBy ?? "anna:global", row.id);
      }
      const updated = this.sqlite.db
        .query("SELECT * FROM collab_deliveries WHERE id = ?")
        .get(row.id) as DeliveryRow;
      return mapDelivery(updated);
    });
  }

  /**
   * Idle-edge mailbox pointer delivery: NEVER interrupts a running turn (`isRecipientIdle === false`).
   * Only when recipient is idle does it return compact pointers grouped by Run in FIFO order.
   */
  public drainIdleEdgePointers(
    recipientSlotId: string,
    isRecipientIdle: boolean,
  ): { delivered: boolean; pointers: CollabMailboxPointerDTO[] } {
    if (!isRecipientIdle) {
      return { delivered: false, pointers: [] };
    }
    const pending = this.checkDeliveries({ recipientSlotId, includeAcked: false, limit: 100 });
    if (pending.length === 0) {
      return { delivered: false, pointers: [] };
    }
    const byRun = new Map<string, CollabDeliveryDTO[]>();
    for (const d of pending) {
      const arr = byRun.get(d.runId) ?? [];
      arr.push(d);
      byRun.set(d.runId, arr);
    }
    const pointers: CollabMailboxPointerDTO[] = [];
    for (const [runId, list] of byRun.entries()) {
      const first = list[0]!;
      pointers.push({
        runId,
        recipientSlotId,
        pendingCount: list.length,
        nextDeliveryId: first.id,
        nextSeqNo: first.seqNo,
        summary: first.payloadSummary,
      });
    }
    return { delivered: true, pointers };
  }

  // ---- Durable Blocking Q&A (`ask --resume <message_id>`) ----

  public askQuestion(input: {
    runId: string;
    dispatchId: string;
    subAgentId?: string | null;
    questionMd: string;
    options?: string[];
  }): { question: CollabQuestionDTO; delivery: CollabDeliveryDTO } {
    const run = this.getRun(input.runId);
    if (!run) {
      throw new AnnaRpcError("NOT_FOUND", `Collab run not found: ${input.runId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const dispatch = this.getDispatch(input.dispatchId);
    if (!dispatch || dispatch.runId !== run.id) {
      throw new AnnaRpcError("NOT_FOUND", `Dispatch not found in run: ${input.dispatchId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const now = Date.now();
    const id = uuidv7("qst");
    const messageId = `msg_${uuidv7()}`;

    return this.sqlite.transaction(() => {
      this.sqlite.db
        .query(
          `INSERT INTO collab_questions (
            id, run_id, dispatch_id, sub_agent_id, message_id, question_md,
            options_json, status, answer_text, answered_by, answered_at, resumed_at,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, NULL, ?, ?)`,
        )
        .run(
          id,
          run.id,
          dispatch.id,
          input.subAgentId ?? dispatch.targetSubAgentId ?? null,
          messageId,
          input.questionMd,
          JSON.stringify(input.options ?? []),
          now,
          now,
        );

      this.sqlite.db
        .query("UPDATE collab_dispatches SET status = 'waiting_question', updated_at = ? WHERE id = ?")
        .run(now, dispatch.id);

      const delivery = this.enqueueDelivery({
        runId: run.id,
        dispatchId: dispatch.id,
        recipientSlotId: dispatch.originSlotId ?? "anna:global",
        kind: "question_opened",
        payloadSummary: `Question (${messageId}): ${input.questionMd.slice(0, 120)}`,
        payload: { questionId: id, messageId, questionMd: input.questionMd, options: input.options ?? [] },
        consumerGeneration: run.consumerGeneration,
      });

      const row = this.sqlite.db
        .query("SELECT * FROM collab_questions WHERE id = ?")
        .get(id) as QuestionRow;
      return { question: mapQuestion(row), delivery };
    });
  }

  public answerQuestion(input: {
    questionIdOrMessageId: string;
    answerText: string;
    answeredBy?: string;
  }): CollabQuestionDTO {
    const row = this.sqlite.db
      .query("SELECT * FROM collab_questions WHERE id = ? OR message_id = ?")
      .get(input.questionIdOrMessageId, input.questionIdOrMessageId) as QuestionRow | null;
    if (!row) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Collab question not found: ${input.questionIdOrMessageId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const now = Date.now();
    this.sqlite.db
      .query(
        `UPDATE collab_questions
         SET status = 'answered', answer_text = ?, answered_by = ?, answered_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(input.answerText, input.answeredBy ?? "user", now, now, row.id);
    const updated = this.sqlite.db
      .query("SELECT * FROM collab_questions WHERE id = ?")
      .get(row.id) as QuestionRow;
    return mapQuestion(updated);
  }

  /**
   * Breakpoint continuation (`ask --resume <message_id>`): works even after an `annad` restart.
   */
  public resumeQuestion(messageId: string): {
    resumed: boolean;
    question: CollabQuestionDTO;
    dispatch: CollabDispatchDTO | null;
  } {
    const row = this.sqlite.db
      .query("SELECT * FROM collab_questions WHERE message_id = ?")
      .get(messageId) as QuestionRow | null;
    if (!row) {
      throw new AnnaRpcError("NOT_FOUND", `Question message_id not found: ${messageId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const now = Date.now();
    if (row.status === "answered") {
      this.sqlite.db
        .query("UPDATE collab_questions SET resumed_at = COALESCE(resumed_at, ?), updated_at = ? WHERE id = ?")
        .run(now, now, row.id);
      this.sqlite.db
        .query(
          "UPDATE collab_dispatches SET status = 'running', updated_at = ? WHERE id = ? AND status = 'waiting_question'",
        )
        .run(now, row.dispatch_id);
      const updated = this.sqlite.db
        .query("SELECT * FROM collab_questions WHERE id = ?")
        .get(row.id) as QuestionRow;
      return {
        resumed: true,
        question: mapQuestion(updated),
        dispatch: this.getDispatch(row.dispatch_id),
      };
    }
    return {
      resumed: false,
      question: mapQuestion(row),
      dispatch: this.getDispatch(row.dispatch_id),
    };
  }

  // ---- Cross-Host Federation Receive & Sequence-Watermarked ACK Sync ----

  public getFederationByAddress(logicalAddress: string): CollabFederationDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM collab_federation WHERE logical_address = ?")
      .get(logicalAddress) as FederationRow | null;
    return row ? mapFederation(row) : null;
  }

  public listFederations(runId?: string): CollabFederationDTO[] {
    const rows = runId
      ? (this.sqlite.db
          .query("SELECT * FROM collab_federation WHERE run_id = ? ORDER BY updated_at DESC")
          .all(runId) as FederationRow[])
      : (this.sqlite.db
          .query("SELECT * FROM collab_federation ORDER BY updated_at DESC")
          .all() as FederationRow[]);
    return rows.map(mapFederation);
  }

  /**
   * Monotonic sequence watermark sync from remote peer (`seq > lastAckedSeq`).
   * Duplicate / out-of-order replays are idempotently ignored (`applied: false`).
   */
  public syncFederationAck(input: {
    logicalAddress: string;
    seq: number;
    remoteStatus: string;
    remoteSubAgentId?: string;
    summary?: string;
    errorMessage?: string;
  }): { applied: boolean; federation: CollabFederationDTO; delivery: CollabDeliveryDTO | null } {
    const existing = this.getFederationByAddress(input.logicalAddress);
    if (!existing) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Federated dispatch not found: ${input.logicalAddress}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    if (input.seq <= existing.lastAckedSeq) {
      return { applied: false, federation: existing, delivery: null };
    }
    const now = Date.now();
    const run = this.getRun(existing.runId)!;

    return this.sqlite.transaction(() => {
      this.sqlite.db
        .query(
          `UPDATE collab_federation
           SET last_acked_seq = ?, remote_status = ?,
               remote_sub_agent_id = COALESCE(?, remote_sub_agent_id),
               error_message = ?, last_sync_at = ?, updated_at = ?
           WHERE logical_address = ?`,
        )
        .run(
          input.seq,
          input.remoteStatus,
          input.remoteSubAgentId ?? null,
          input.errorMessage ?? null,
          now,
          now,
          input.logicalAddress,
        );

      let delivery: CollabDeliveryDTO | null = null;
      if (input.remoteStatus === "completed") {
        const res = this.completeDispatch({
          dispatchId: existing.dispatchId,
          summary: input.summary ?? `Federated dispatch ${input.logicalAddress} completed`,
        });
        delivery = res.delivery;
      } else if (input.remoteStatus === "failed") {
        const res = this.failDispatch({
          dispatchId: existing.dispatchId,
          errorMessage: input.errorMessage ?? `Federated dispatch ${input.logicalAddress} failed`,
        });
        delivery = res.delivery;
      } else {
        this.sqlite.db
          .query("UPDATE collab_dispatches SET status = 'running', updated_at = ? WHERE id = ?")
          .run(now, existing.dispatchId);
        delivery = this.enqueueDelivery({
          runId: existing.runId,
          dispatchId: existing.dispatchId,
          recipientSlotId: "anna:global",
          kind: "federation_sync",
          payloadSummary:
            input.summary ??
            `Federation ${input.logicalAddress} seq=${input.seq} status=${input.remoteStatus}`,
          payload: {
            logicalAddress: input.logicalAddress,
            seq: input.seq,
            remoteStatus: input.remoteStatus,
            remoteSubAgentId: input.remoteSubAgentId ?? existing.remoteSubAgentId,
          },
          consumerGeneration: run.consumerGeneration,
        });
      }

      this.journal?.append({
        type: "bus.federationUpdated",
        projectId: run.projectId,
        payload: {
          logicalAddress: input.logicalAddress,
          seq: input.seq,
          remoteStatus: input.remoteStatus,
          remoteSubAgentId: input.remoteSubAgentId ?? existing.remoteSubAgentId,
        },
      });

      return {
        applied: true,
        federation: this.getFederationByAddress(input.logicalAddress)!,
        delivery,
      };
    });
  }
}
