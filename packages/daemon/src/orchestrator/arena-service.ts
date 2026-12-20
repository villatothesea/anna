/**
 * Orca-style Multi-CLI Fan-out Arena (Best-of-N) Service.
 * Inspired by stablyai/orca (MIT).
 */
import { existsSync } from "node:fs";
import type {
  ArenaCandidateComparisonDTO,
  ArenaComparisonDTO,
  ArenaRunDTO,
  ArenaStatus,
  CliDriverId,
  SubAgentDTO,
  ThinkingLevel,
  WorktreeMergeResultDTO,
} from "@anna/shared";
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import type { DiffService } from "../worktree/diff-service.ts";
import { runShellVerifyCommand, type MergePipeline } from "../worktree/merge-pipeline.ts";
import type { LifecycleService } from "./lifecycle-service.ts";
import { slugify } from "../utils/id.ts";
import { normalizeTaskIntentTitle } from "./task-title.ts";

export interface ArenaServiceDeps {
  sqlite: AnnaSqlite;
  repos: Repositories;
  journal: EventJournal;
  diffService: DiffService;
  lifecycle: LifecycleService;
  mergePipeline: MergePipeline;
  onArenaWinnerMerged?: (projectId: string, planStepId: string | null) => Promise<void>;
}

const SLOT_LETTERS = ["A", "B", "C", "D"];

export class ArenaService {
  private readonly deps: ArenaServiceDeps;

  constructor(deps: ArenaServiceDeps) {
    this.deps = deps;
  }

  public listArenas(projectId: string, status?: ArenaStatus): ArenaRunDTO[] {
    return this.deps.repos.arenas.listByProject(projectId, status);
  }

  public async fanout(input: {
    projectId: string;
    planStepId?: string;
    title: string;
    taskSummary?: string;
    specMd: string;
    cliDrivers: CliDriverId[];
    /** Optional thinking / effort level for every candidate (each keeps its CLI's default model). */
    thinking?: ThinkingLevel;
    allowedPaths?: string[];
    dependsOn?: string[];
    verifyCmd?: string;
    autoStart?: boolean;
  }): Promise<{ arena: ArenaRunDTO; candidates: SubAgentDTO[] }> {
    const project = this.deps.repos.projects.getById(input.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${input.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    // Fail fast before any arena row exists when the project has no git yet.
    await this.deps.lifecycle.assertProjectGitReady(project);
    const normalizedTitle = normalizeTaskIntentTitle(input.title, "赛马实现");
    const arenaIndex = this.deps.repos.arenas.countByProject(project.id) + 1;
    const arena = this.deps.repos.arenas.create({
      projectId: project.id,
      planStepId: input.planStepId ?? null,
      title: normalizedTitle,
      promptSpecMd: input.specMd,
      allowedPaths: input.allowedPaths ?? ["**"],
      verifyCmd: input.verifyCmd ?? project.verifyCmd ?? null,
      candidateClis: input.cliDrivers,
    });

    if (input.planStepId) {
      this.deps.repos.plans.updateStep(input.planStepId, {
        arenaId: arena.id,
        status: "running",
      });
    }

    const shortUid = Math.random().toString(36).slice(2, 6);
    const titleSlug = slugify(normalizedTitle, "arena").slice(0, 20);
    const candidates: SubAgentDTO[] = [];

    for (let i = 0; i < input.cliDrivers.length; i++) {
      const cli = input.cliDrivers[i]!;
      const slot = i + 1;
      const letter = SLOT_LETTERS[i] ?? String(slot);
      const code = `ARENA-${arenaIndex}${letter}`;
      const branch = `wt/arena-${arenaIndex}-${cli}-${titleSlug}-${shortUid}`;

      const candidate = await this.deps.lifecycle.spawnSubAgent({
        projectId: project.id,
        planStepId: input.planStepId ?? null,
        arenaId: arena.id,
        arenaSlot: slot,
        customCode: code,
        customBranch: branch,
        taskTitle: normalizedTitle,
        ...(input.taskSummary !== undefined ? { taskSummary: input.taskSummary } : {}),
        specMd: input.specMd,
        cliDriver: cli,
        ...(input.thinking ? { thinking: input.thinking } : {}),
        dependsOn: input.dependsOn ?? [],
        allowedPaths: input.allowedPaths ?? ["**"],
        autoStart: input.autoStart ?? false,
      });
      candidates.push(candidate);
    }

    this.deps.journal.append({
      type: "arena.started",
      projectId: project.id,
      payload: { arena, candidates },
    });

    return { arena, candidates };
  }

  /**
   * Called whenever an arena candidate submits handoff or completes its turn.
   * Executes the objective `verifyCmd` in the candidate's isolated worktree and records metrics.
   * Transitions the arena to `comparing` once all candidates have finished.
   */
  public async evaluateCandidate(subAgentId: string): Promise<void> {
    const candidate = this.deps.repos.subAgents.getById(subAgentId);
    if (!candidate || !candidate.arenaId) return;

    const arena = this.deps.repos.arenas.getById(candidate.arenaId);
    if (!arena || arena.status === "winner_merged" || arena.status === "cancelled") return;

    const diff = await this.deps.diffService.computeDiff(candidate.id);
    const verifyCmd = arena.verifyCmd;

    if (verifyCmd && existsSync(candidate.worktreePath)) {
      const res = await runShellVerifyCommand(verifyCmd, candidate.worktreePath);
      this.deps.repos.subAgents.update(candidate.id, {
        verifyPassed: res.passed,
        verifyDurationMs: res.durationMs,
        diffAdd: diff.stats.add,
        diffDel: diff.stats.del,
        scopeViolations: diff.scopeViolations,
      });
    } else {
      this.deps.repos.subAgents.update(candidate.id, {
        verifyPassed: diff.scopeViolations.length === 0,
        verifyDurationMs: 0,
        diffAdd: diff.stats.add,
        diffDel: diff.stats.del,
        scopeViolations: diff.scopeViolations,
      });
    }

    const siblings = this.deps.repos.subAgents.listByArena(arena.id);
    const allFinished = siblings.every((s) =>
      ["review", "ok", "waiting", "failed", "discarded"].includes(s.status),
    );
    if (allFinished && arena.status === "running") {
      const updatedArena = this.deps.repos.arenas.updateStatus(arena.id, "comparing")!;
      this.deps.journal.append({
        type: "arena.updated",
        projectId: arena.projectId,
        payload: { arena: updatedArena },
      });
    }
  }

  public async compare(arenaId: string): Promise<ArenaComparisonDTO> {
    const arena = this.deps.repos.arenas.getById(arenaId);
    if (!arena) {
      throw new AnnaRpcError("NOT_FOUND", `Arena run not found: ${arenaId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const subAgents = this.deps.repos.subAgents.listByArena(arenaId);
    const candidates: ArenaCandidateComparisonDTO[] = [];

    for (const sa of subAgents) {
      const diff = existsSync(sa.worktreePath)
        ? await this.deps.diffService.computeDiff(sa.id)
        : null;
      const latest = this.deps.repos.subAgents.getById(sa.id) ?? sa;

      candidates.push({
        subAgentId: latest.id,
        code: latest.code,
        arenaSlot: latest.arenaSlot,
        cliDriver: latest.cliDriver,
        branch: latest.branch,
        portOffset: latest.portOffset,
        status: latest.status,
        diffAdd: diff ? diff.stats.add : latest.diffAdd,
        diffDel: diff ? diff.stats.del : latest.diffDel,
        changedFiles: diff ? diff.files.map((f) => f.filePath) : [],
        scopeViolations: diff ? diff.scopeViolations : latest.scopeViolations,
        verifyPassed: latest.verifyPassed,
        verifyDurationMs: latest.verifyDurationMs,
        costSpentUsd: latest.costSpentUsd,
        handoffSummaryMd: latest.handoffSummaryMd,
        updatedAt: latest.updatedAt,
      });
    }

    return { arena, candidates };
  }

  public async pickWinner(input: {
    arenaId: string;
    winnerSubAgentId: string;
    autoDiscardOthers?: boolean;
  }): Promise<{
    arena: ArenaRunDTO;
    mergeResult: WorktreeMergeResultDTO;
    discardedAgentIds: string[];
  }> {
    const arena = this.deps.repos.arenas.getById(input.arenaId);
    if (!arena) {
      throw new AnnaRpcError("NOT_FOUND", `Arena run not found: ${input.arenaId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const candidates = this.deps.repos.subAgents.listByArena(arena.id);
    const winner = candidates.find((c) => c.id === input.winnerSubAgentId);
    if (!winner) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Sub-agent ${input.winnerSubAgentId} is not a candidate of arena ${arena.id}`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    // 1. Run 4-step controlled merge pipeline on the chosen winner
    const mergeResult = await this.deps.mergePipeline.executeMerge(winner.id);
    if (!mergeResult.merged) {
      return {
        arena,
        mergeResult,
        discardedAgentIds: [],
      };
    }

    // 2. Mark arena winner_merged (merge history lives in git/audit logs, not project_memory)
    const updatedArena = this.deps.sqlite.transaction(() => {
      const nextArena = this.deps.repos.arenas.updateStatus(
        arena.id,
        "winner_merged",
        winner.id,
      )!;

      if (arena.planStepId) {
        this.deps.repos.plans.updateStep(arena.planStepId, {
          status: "merged",
          subAgentId: winner.id,
        });
      }

      return nextArena;
    });

    // 3. Auto-discard all runner-up candidates (Orca zero-residue cleanup)
    const discardedAgentIds: string[] = [];
    if (input.autoDiscardOthers !== false) {
      const runnersUp = candidates.filter((c) => c.id !== winner.id && !c.merged);
      for (const other of runnersUp) {
        await this.deps.lifecycle.discardSubAgent({
          subAgentId: other.id,
          deleteBranch: true,
          reason: "arena_runner_up",
        });
        discardedAgentIds.push(other.id);
      }
    }

    this.deps.journal.append({
      type: "arena.resolved",
      projectId: arena.projectId,
      payload: {
        arena: updatedArena,
        winnerSubAgentId: winner.id,
        discardedAgentIds,
      },
    });

    if (this.deps.onArenaWinnerMerged) {
      await this.deps.onArenaWinnerMerged(arena.projectId, arena.planStepId);
    }

    return {
      arena: updatedArena,
      mergeResult,
      discardedAgentIds,
    };
  }

  public async cancel(arenaId: string): Promise<{ cancelled: true; discardedAgentIds: string[] }> {
    const arena = this.deps.repos.arenas.getById(arenaId);
    if (!arena) {
      throw new AnnaRpcError("NOT_FOUND", `Arena run not found: ${arenaId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const candidates = this.deps.repos.subAgents.listByArena(arenaId);
    const discardedAgentIds: string[] = [];
    for (const c of candidates) {
      if (!c.merged && c.status !== "discarded") {
        await this.deps.lifecycle.discardSubAgent({
          subAgentId: c.id,
          deleteBranch: true,
          reason: "arena_cancelled",
        });
        discardedAgentIds.push(c.id);
      }
    }

    const updated = this.deps.repos.arenas.updateStatus(arenaId, "cancelled")!;
    this.deps.journal.append({
      type: "arena.resolved",
      projectId: arena.projectId,
      payload: {
        arena: updated,
        discardedAgentIds,
      },
    });

    return { cancelled: true, discardedAgentIds };
  }
}
