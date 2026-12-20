/**
 * 4-Step Controlled Merge & Verification Pipeline.
 * Inspired by huacnlee/noop (MIT) src/merge.ts.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { WorktreeMergeResultDTO } from "@anna/shared";
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import type { PtyHub } from "../harness/pty-hub.ts";
import type { DiffService } from "./diff-service.ts";
import { execGit, WINDOWS_BASE_AGENT_ENV } from "./git.ts";
import { inspectProjectAnnaYaml } from "./anna-yaml.ts";
import { runWorktreeTeardown } from "./env-isolator.ts";
import { unlinkWorktreeManagedSkills } from "../cli-supply/skill-sync-engine.ts";
import { ensureLocalGitIdentity, getHeadCommit, removeAgentWorktree } from "./manager.ts";
import { advanceChecklistOnMerge } from "../orchestrator/task-checklist.ts";
import type { TaskCardService } from "../orchestrator/task-card-service.ts";

export interface MergePipelineDeps {
  sqlite: AnnaSqlite;
  repos: Repositories;
  journal: EventJournal;
  diffService: DiffService;
  processRegistry: ProcessTreeRegistry;
  ptyHub: PtyHub;
  taskCards?: TaskCardService;
  onPostMerge?: (projectId: string, subAgentId: string) => Promise<{ unlockedStepCodes?: string[] } | void>;
}

export interface ExecuteMergeOptions {
  skipVerify?: boolean;
  commitMessage?: string;
  lockTimeoutMs?: number;
  /**
   * When true (default), keeps the worktree alive after merging into main, aligns the branch to
   * main HEAD, archives this round's delivered checklist items, and transitions the Worker back
   * to `waiting` standby for reuse. Pass `false` or `postMerge: "archive"` to explicitly reclaim
   * the worktree via GC and archive/retire the Worker.
   */
  keepWarm?: boolean;
  /** Explicit post-merge mode alias (`"keep_warm"` | `"archive"`). Overrides `keepWarm` when set. Default `"keep_warm"`. */
  postMerge?: "keep_warm" | "archive";
  /** Optional inverse alias for `keepWarm` (`archive: true` => archive & GC). */
  archive?: boolean;
}

function resolveKeepWarm(options?: ExecuteMergeOptions): boolean {
  if (options?.postMerge !== undefined) {
    return options.postMerge === "keep_warm";
  }
  if (options?.keepWarm !== undefined) {
    return options.keepWarm;
  }
  if (options?.archive !== undefined) {
    return !options.archive;
  }
  return true;
}

export async function runShellVerifyCommand(
  cmd: string,
  cwd: string,
  timeoutMs = 300_000,
): Promise<{ passed: boolean; durationMs: number; output: string }> {
  const start = Date.now();
  const argv =
    process.platform === "win32"
      ? ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmd]
      : ["sh", "-c", cmd];

  const proc = Bun.spawn(argv, {
    cwd,
    env: WINDOWS_BASE_AGENT_ENV,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);

  const durationMs = Date.now() - start;
  const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
  return {
    passed: !timedOut && exitCode === 0,
    durationMs,
    output: timedOut ? `Command timed out after ${timeoutMs}ms\n${combined}` : combined,
  };
}

export class MergePipeline {
  private readonly deps: MergePipelineDeps;
  /** Per-project async FIFO mutex: concurrent merges on the same project serialize cleanly; distinct projects run in parallel. */
  private readonly projectMergeMutex = new Map<string, Promise<void>>();

  constructor(deps: MergePipelineDeps) {
    this.deps = deps;
  }

  public isProjectMergeLocked(projectId: string): boolean {
    return this.projectMergeMutex.has(projectId);
  }

  private async withProjectMergeLock<T>(
    projectId: string,
    fn: () => Promise<T>,
    lockTimeoutMs?: number,
  ): Promise<T> {
    const prev = this.projectMergeMutex.get(projectId) ?? Promise.resolve();
    if (lockTimeoutMs !== undefined && lockTimeoutMs > 0 && this.projectMergeMutex.has(projectId)) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const acquired = await Promise.race([
        prev.catch(() => {}).then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), lockTimeoutMs);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (!acquired) {
        throw new AnnaRpcError(
          "MERGE_LOCK_BUSY",
          `Project ${projectId} merge lock is busy (timed out after ${lockTimeoutMs}ms). Retry once the current merge finishes.`,
          JSON_RPC_ERRORS.CONFLICT,
        );
      }
    }

    const currentTail = this.projectMergeMutex.get(projectId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = currentTail.catch(() => {}).then(() => gate);
    this.projectMergeMutex.set(projectId, nextTail);

    await currentTail.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.projectMergeMutex.get(projectId) === nextTail) {
        this.projectMergeMutex.delete(projectId);
      }
    }
  }

  private emitProgress(
    projectId: string,
    subAgentId: string,
    step: 1 | 2 | 3 | 4,
    state: "WAIT" | "RUN" | "PASS" | "FAIL",
    detail?: string,
  ): void {
    this.deps.journal.append({
      type: "worktree.mergeProgress",
      projectId,
      subAgentId,
      payload: {
        subAgentId,
        step,
        state,
        ...(detail ? { detail } : {}),
      },
    });
  }

  private resolveVerifyCommand(projectRoot: string, configuredVerifyCmd: string | null): string | null {
    if (configuredVerifyCmd && configuredVerifyCmd.trim().length > 0) {
      return configuredVerifyCmd.trim();
    }
    if (existsSync(join(projectRoot, "Cargo.toml"))) {
      return "cargo check";
    }
    if (existsSync(join(projectRoot, "tsconfig.json"))) {
      return "bun x tsc --noEmit";
    }
    return null;
  }

  public async executeMerge(
    subAgentId: string,
    options?: ExecuteMergeOptions,
  ): Promise<WorktreeMergeResultDTO> {
    const initial = this.deps.repos.subAgents.getById(subAgentId);
    if (!initial) {
      throw new AnnaRpcError("WORKER_NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (initial.merged) {
      return {
        merged: true,
        ...(initial.mergedCommit ? { mergedCommit: initial.mergedCommit } : {}),
      };
    }

    return this.withProjectMergeLock(
      initial.projectId,
      () => this.executeMergeLocked(subAgentId, options),
      options?.lockTimeoutMs,
    );
  }

  private async executeMergeLocked(
    subAgentId: string,
    options?: ExecuteMergeOptions,
  ): Promise<WorktreeMergeResultDTO> {
    const subAgent = this.deps.repos.subAgents.getById(subAgentId);
    if (!subAgent) {
      throw new AnnaRpcError("WORKER_NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (subAgent.merged) {
      return {
        merged: true,
        ...(subAgent.mergedCommit ? { mergedCommit: subAgent.mergedCommit } : {}),
      };
    }
    const isolationMode = subAgent.isolationMode ?? "worktree";
    if (isolationMode !== "worktree") {
      throw new AnnaRpcError(
        "WORKTREE_REQUIRED",
        `Sub-agent ${subAgent.code} runs in '${isolationMode}' mode and has no Git worktree branch to merge. Mark its checklist items 'done' to complete it instead.`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const project = this.deps.repos.projects.getById(subAgent.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${subAgent.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const activeCardIdBeforeMerge =
      this.deps.taskCards?.findActiveCardIdBySubAgent(subAgent.id) ?? null;

    // ---- STEP 1: Soft ScopeFence Advisory + Unresolved Annotations + Finalize Worktree Commit ----
    this.emitProgress(project.id, subAgent.id, 1, "RUN", "Checking scope advisory & clean snapshot");
    const diff = await this.deps.diffService.computeDiff(subAgent.id);
    const scopeAdvisoryNote =
      diff.scopeViolations.length > 0
        ? `Scope advisory (${diff.scopeViolations.length} outside suggested paths: ${diff.scopeViolations.join(", ")})`
        : "Scope fence clean";

    const fixingAnns = this.deps.repos.annotations.listFixingBySubAgent(subAgent.id);
    if (fixingAnns.length > 0) {
      const detail = `There are ${fixingAnns.length} unresolved diff annotations`;
      this.emitProgress(project.id, subAgent.id, 1, "FAIL", detail);
      return { merged: false, failedStep: 1, errorDetail: detail };
    }

    // Pause watcher before running mutating git commands inside worktree
    this.deps.diffService.stopWatching(subAgent.id);

    // Auto-commit any uncommitted changes in the sub-agent worktree
    if (existsSync(subAgent.worktreePath)) {
      unlinkWorktreeManagedSkills(subAgent.worktreePath);
      await ensureLocalGitIdentity(subAgent.worktreePath);
      const st = await execGit(subAgent.worktreePath, ["--no-optional-locks", "status", "--porcelain"]);
      if (st.stdout.trim().length > 0) {
        await execGit(subAgent.worktreePath, ["add", "-A", "--", ".", ":!node_modules"]);
        const stagedCheck = await execGit(subAgent.worktreePath, ["diff", "--cached", "--quiet"], {
          allowFailure: true,
        });
        if (stagedCheck.exitCode !== 0) {
          const customCommitMsg = options?.commitMessage?.trim();
          await execGit(subAgent.worktreePath, [
            "commit",
            "-m",
            customCommitMsg || `chore(${subAgent.code.toLowerCase()}): finalize changes for ${subAgent.taskTitle}`,
          ]);
        }
      }
      const headCommit = await getHeadCommit(subAgent.worktreePath);
      this.deps.repos.subAgents.update(subAgent.id, { headCommit });
    }
    const activeCardBeforeMerge = activeCardIdBeforeMerge
      ? this.deps.repos.taskCards.getById(activeCardIdBeforeMerge)
      : null;
    const preRebaseCardDiff =
      activeCardBeforeMerge?.cardBaseCommit && existsSync(subAgent.worktreePath)
        ? await this.deps.diffService.computeNetDiffFromBaseline(
            subAgent.worktreePath,
            activeCardBeforeMerge.cardBaseCommit,
          )
        : null;
    this.emitProgress(project.id, subAgent.id, 1, "PASS", `${scopeAdvisoryNote} & branch finalized`);

    // ---- STEP 2: Rebase onto Latest Integration Branch HEAD + Fast-Forward Merge ----
    this.emitProgress(
      project.id,
      subAgent.id,
      2,
      "RUN",
      `Rebasing ${subAgent.branch} onto ${project.integrationBranch} & fast-forward merging`,
    );

    await ensureLocalGitIdentity(project.rootPath);

    // Ensure main repo is on integration branch before reading latest HEAD
    const curBranchRes = await execGit(project.rootPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (curBranchRes.stdout.trim() !== project.integrationBranch) {
      await execGit(project.rootPath, ["checkout", project.integrationBranch]);
    }
    const prevMainCommit = await getHeadCommit(project.rootPath);

    // Idempotent short-circuit for keep-warm retries: if the worktree HEAD is already equal to
    // integrationBranch HEAD (same mergedCommit already sealed) and there is no active unmerged
    // round card, return success immediately without re-running verify or cloning duplicate cards.
    if (existsSync(subAgent.worktreePath)) {
      const wtHeadNow = await getHeadCommit(subAgent.worktreePath);
      if (
        wtHeadNow &&
        prevMainCommit &&
        wtHeadNow === prevMainCommit &&
        subAgent.mergedCommit === prevMainCommit &&
        !activeCardIdBeforeMerge
      ) {
        const keepWarm = options?.keepWarm !== false;
        return {
          merged: true,
          mergedCommit: prevMainCommit,
          keptWarm: keepWarm,
          workerStatus: subAgent.status,
        };
      }
    }

    if (existsSync(subAgent.worktreePath)) {
      await ensureLocalGitIdentity(subAgent.worktreePath);
      const rebaseRes = await execGit(
        subAgent.worktreePath,
        ["rebase", project.integrationBranch],
        { allowFailure: true },
      );
      if (rebaseRes.exitCode !== 0) {
        const conflictOut = await execGit(
          subAgent.worktreePath,
          ["diff", "--name-only", "--diff-filter=U"],
          { allowFailure: true },
        );
        const conflictFiles = conflictOut.stdout
          .split(/\r?\n/)
          .map((f) => f.trim())
          .filter(Boolean);
        await execGit(subAgent.worktreePath, ["rebase", "--abort"], { allowFailure: true });
        const rawErr = (rebaseRes.stderr || rebaseRes.stdout).trim() || "Git rebase conflict";
        const detail =
          conflictFiles.length > 0
            ? `MERGE_CONFLICT (${conflictFiles.join(", ")}): ${rawErr}`
            : `MERGE_CONFLICT: ${rawErr}`;
        this.emitProgress(project.id, subAgent.id, 2, "FAIL", detail);
        return {
          merged: false,
          failedStep: 2,
          failedStage: "rebase",
          errorDetail: detail,
          outputTail: rawErr.slice(-1200),
          ...(conflictFiles.length > 0 ? { conflictFiles } : {}),
        };
      }
      const rebasedHead = await getHeadCommit(subAgent.worktreePath);
      this.deps.repos.subAgents.update(subAgent.id, {
        baseCommit: prevMainCommit,
        headCommit: rebasedHead,
      });
    }

    const mergeRes = await execGit(
      project.rootPath,
      ["merge", "--ff-only", subAgent.branch],
      { allowFailure: true },
    );

    if (mergeRes.exitCode !== 0) {
      await execGit(project.rootPath, ["merge", "--abort"], { allowFailure: true });
      const detail = (mergeRes.stderr || mergeRes.stdout).trim() || "Git fast-forward merge failed";
      this.emitProgress(project.id, subAgent.id, 2, "FAIL", detail);
      return {
        merged: false,
        failedStep: 2,
        failedStage: "merge",
        errorDetail: detail,
        outputTail: detail.slice(-1200),
      };
    }

    const mergedCommit = await getHeadCommit(project.rootPath);
    this.emitProgress(
      project.id,
      subAgent.id,
      2,
      "PASS",
      `Rebased onto ${prevMainCommit.slice(0, 8)} & fast-forward merged ${mergedCommit.slice(0, 8)}`,
    );

    // ---- STEP 3: Objective Build & Test Verification Gate ----
    // P1-07: Respect approved `anna.yaml` `verifyCmd` when `project.verifyCmd` is unset (unless `automationLocked`)
    const approvedYamlVerifyCmd =
      !project.verifyCmd && !subAgent.automationLocked
        ? (() => {
            const insp = inspectProjectAnnaYaml(project.rootPath, project.annaYamlApprovedSha256, {
              allowProxyEnv: this.deps.repos.settings.getFullSettings().allowProxyEnvInAnnaYaml === true,
            });
            return insp.approved && insp.config?.verifyCmd ? insp.config.verifyCmd : null;
          })()
        : null;
    const verifyCmd = options?.skipVerify
      ? null
      : this.resolveVerifyCommand(project.rootPath, project.verifyCmd ?? approvedYamlVerifyCmd);
    this.emitProgress(
      project.id,
      subAgent.id,
      3,
      "RUN",
      options?.skipVerify
        ? "Verification skipped by caller (skipVerify=true)"
        : verifyCmd
          ? `Running verify_cmd: ${verifyCmd}`
          : "No verify_cmd configured (auto-pass)",
    );

    if (verifyCmd) {
      const verify = await runShellVerifyCommand(verifyCmd, project.rootPath);
      this.deps.repos.subAgents.update(subAgent.id, {
        verifyPassed: verify.passed,
        verifyDurationMs: verify.durationMs,
      });
      if (!verify.passed) {
        // Roll back integration branch immediately so main is never broken!
        await execGit(project.rootPath, ["reset", "--hard", prevMainCommit]);
        const outputTail = verify.output.slice(-1200);
        const detail = `verify_cmd failed (${verify.durationMs}ms): ${verify.output.slice(0, 1200)}`;
        this.emitProgress(project.id, subAgent.id, 3, "FAIL", detail);
        return {
          merged: false,
          failedStep: 3,
          failedStage: "verify",
          errorDetail: detail,
          outputTail,
        };
      }
      this.emitProgress(
        project.id,
        subAgent.id,
        3,
        "PASS",
        `verify_cmd passed (${verify.durationMs}ms)`,
      );
    } else {
      this.deps.repos.subAgents.update(subAgent.id, {
        verifyPassed: true,
        verifyDurationMs: 0,
      });
      this.emitProgress(project.id, subAgent.id, 3, "PASS", "Verification skipped (none configured)");
    }

    // ---- STEP 4: Finalize Sub-Agent State (Keep Warm vs Archive & Worktree GC) ----
    // Merge history is recorded via git commits, `sub_agents.merged_commit`, `task_cards` (Briefing V2),
    // and `worktree.mergeProgress` / `subagent.updated` journal events. Do NOT auto-write
    // merge logs or handoff summaries into `project_memory` (reserved for curated
    // long-term redlines, decisions, and explicit memory updates).
    const keepWarm = resolveKeepWarm(options);

    // Collect merged commits, changed files & numstat diff between prevMainCommit and mergedCommit
    // for Briefing V2 `task_cards` ledger + automatic channel inference + post-rebase commit provenance.
    let mergedCommitsList: string[] = [mergedCommit];
    let mergedCommitEntries: Array<{ sha: string; subject: string }> = [];
    let mergedChangedFiles: string[] = [];
    let mergedDiffAdd = subAgent.diffAdd ?? 0;
    let mergedDiffDel = subAgent.diffDel ?? 0;
    if (prevMainCommit && mergedCommit && prevMainCommit !== mergedCommit) {
      const [logRes, nameRes, numRes] = await Promise.all([
        execGit(project.rootPath, ["log", "--format=%H%x1f%s", `${prevMainCommit}..${mergedCommit}`], {
          allowFailure: true,
          timeoutMs: 8000,
        }),
        execGit(project.rootPath, ["diff", "--name-only", `${prevMainCommit}..${mergedCommit}`], {
          allowFailure: true,
          timeoutMs: 8000,
        }),
        execGit(project.rootPath, ["diff", "--numstat", `${prevMainCommit}..${mergedCommit}`], {
          allowFailure: true,
          timeoutMs: 8000,
        }),
      ]);
      if (logRes.exitCode === 0) {
        const entries: Array<{ sha: string; subject: string }> = [];
        for (const rawLine of logRes.stdout.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          const sep = line.indexOf("\x1f");
          if (sep > 0) {
            const sha = line.slice(0, sep).trim();
            const subject = line.slice(sep + 1).trim();
            if (sha) entries.push({ sha, subject });
          } else {
            entries.push({ sha: line, subject: "" });
          }
        }
        if (entries.length > 0) {
          mergedCommitEntries = entries;
          mergedCommitsList = entries.map((e) => e.sha);
        }
      }
      if (nameRes.exitCode === 0) {
        mergedChangedFiles = nameRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      }
      if (numRes.exitCode === 0) {
        let add = 0;
        let del = 0;
        for (const line of numRes.stdout.split(/\r?\n/)) {
          const parts = line.split("\t");
          if (parts.length >= 2) {
            const a = Number(parts[0]);
            const d = Number(parts[1]);
            if (Number.isFinite(a)) add += a;
            if (Number.isFinite(d)) del += d;
          }
        }
        mergedDiffAdd = add;
        mergedDiffDel = del;
      }
    }

    if (keepWarm) {
      this.emitProgress(
        project.id,
        subAgent.id,
        4,
        "RUN",
        "Finalizing merge & aligning worktree to main (keep warm)",
      );

      // Align the retained worktree branch cleanly to the latest integration branch HEAD
      if (existsSync(subAgent.worktreePath)) {
        const wtHead = await getHeadCommit(subAgent.worktreePath);
        if (wtHead !== mergedCommit) {
          const ffRes = await execGit(
            subAgent.worktreePath,
            ["merge", "--ff-only", project.integrationBranch],
            { allowFailure: true },
          );
          if (ffRes.exitCode !== 0) {
            await execGit(subAgent.worktreePath, ["reset", "--hard", mergedCommit]);
          }
        }
      }

      const updatedSubAgent = this.deps.sqlite.transaction(() => {
        const latestSubAgent = this.deps.repos.subAgents.getById(subAgent.id) ?? subAgent;
        const mergedChecklist = advanceChecklistOnMerge(latestSubAgent.checklist ?? []);

        const updated = this.deps.repos.subAgents.update(subAgent.id, {
          merged: false,
          mergedCommit,
          baseCommit: mergedCommit,
          headCommit: mergedCommit,
          status: "waiting",
          pid: null,
          takeoverActive: false,
          diffAdd: 0,
          diffDel: 0,
          scopeViolations: [],
          lastDiffHash: null,
          reviewNotifiedAt: null,
          ...(mergedChecklist.changed ? { checklist: mergedChecklist.items } : {}),
        })!;

        if (subAgent.planStepId) {
          this.deps.repos.plans.updateStep(subAgent.planStepId, {
            status: "merged",
            subAgentId: subAgent.id,
          });
        }

        this.deps.journal.append({
          type: "subagent.updated",
          projectId: project.id,
          subAgentId: updated.id,
          payload: { subAgent: updated },
        });

        this.deps.taskCards?.onWorkerMerged({
          project,
          subAgent: latestSubAgent,
          cardId: activeCardIdBeforeMerge,
          mergedCommit,
          baseCommit: prevMainCommit,
          commits: mergedCommitsList,
          commitEntries: mergedCommitEntries,
          changedFiles: mergedChangedFiles,
          diffAdd: mergedDiffAdd,
          diffDel: mergedDiffDel,
          ...(preRebaseCardDiff
            ? { cardDiffAdd: preRebaseCardDiff.add, cardDiffDel: preRebaseCardDiff.del }
            : {}),
          verifyPassed: true,
        });

        return updated;
      });

      this.emitProgress(
        project.id,
        updatedSubAgent.id,
        4,
        "PASS",
        `Merge finalized; worktree aligned to ${mergedCommit.slice(0, 8)} and kept warm (waiting)`,
      );

      let unlockedStepCodes: string[] | undefined;
      if (this.deps.onPostMerge) {
        const postRes = await this.deps.onPostMerge(project.id, updatedSubAgent.id);
        if (postRes && Array.isArray(postRes.unlockedStepCodes) && postRes.unlockedStepCodes.length > 0) {
          unlockedStepCodes = postRes.unlockedStepCodes;
        }
      }

      return {
        merged: true,
        mergedCommit,
        keptWarm: true,
        workerStatus: updatedSubAgent.status,
        ...(unlockedStepCodes ? { unlockedStepCodes } : {}),
      };
    }

    this.emitProgress(project.id, subAgent.id, 4, "RUN", "Finalizing merge & cleaning up worktree");

    // 4a. Stop watcher, close ConPTY, kill process tree, run teardown, remove worktree
    this.deps.diffService.stopWatching(subAgent.id);
    this.deps.ptyHub.closeSession(subAgent.id);
    await this.deps.processRegistry.kill(subAgent.id);
    await runWorktreeTeardown(project, subAgent.worktreePath, subAgent.branch, subAgent.portOffset, {
      automationLocked: Boolean(subAgent.automationLocked),
    });

    const rmResult = await removeAgentWorktree({
      projectRoot: project.rootPath,
      worktreePath: subAgent.worktreePath,
      branch: subAgent.branch,
      deleteBranch: true,
    });

    const finalStatus = rmResult.removed ? "ok" : "pending_gc";

    const updatedSubAgent = this.deps.sqlite.transaction(() => {
      const latestSubAgent = this.deps.repos.subAgents.getById(subAgent.id) ?? subAgent;
      const mergedChecklist = advanceChecklistOnMerge(latestSubAgent.checklist ?? []);

      const updated = this.deps.repos.subAgents.update(subAgent.id, {
        merged: true,
        mergedCommit,
        ...(prevMainCommit && prevMainCommit !== mergedCommit ? { baseCommit: prevMainCommit } : {}),
        status: finalStatus,
        archivedAt: latestSubAgent.archivedAt ?? Date.now(),
        pid: null,
        takeoverActive: false,
        ...(mergedChecklist.changed ? { checklist: mergedChecklist.items } : {}),
      })!;

      if (subAgent.planStepId) {
        this.deps.repos.plans.updateStep(subAgent.planStepId, {
          status: "merged",
          subAgentId: subAgent.id,
        });
      }

      this.deps.journal.append({
        type: "subagent.updated",
        projectId: project.id,
        subAgentId: updated.id,
        payload: { subAgent: updated },
      });

      this.deps.taskCards?.onWorkerMerged({
        project,
        subAgent: latestSubAgent,
        cardId: activeCardIdBeforeMerge,
        mergedCommit,
        baseCommit: prevMainCommit,
        commits: mergedCommitsList,
        commitEntries: mergedCommitEntries,
        changedFiles: mergedChangedFiles,
        diffAdd: mergedDiffAdd,
        diffDel: mergedDiffDel,
        ...(preRebaseCardDiff
          ? { cardDiffAdd: preRebaseCardDiff.add, cardDiffDel: preRebaseCardDiff.del }
          : {}),
        verifyPassed: true,
      });

      return updated;
    });

    this.emitProgress(
      project.id,
      updatedSubAgent.id,
      4,
      "PASS",
      rmResult.removed
        ? "Merge finalized & worktree reclaimed"
        : "Merge finalized; worktree queued for GcReaper",
    );

    let unlockedStepCodes: string[] | undefined;
    if (this.deps.onPostMerge) {
      const postRes = await this.deps.onPostMerge(project.id, updatedSubAgent.id);
      if (postRes && Array.isArray(postRes.unlockedStepCodes) && postRes.unlockedStepCodes.length > 0) {
        unlockedStepCodes = postRes.unlockedStepCodes;
      }
    }

    return {
      merged: true,
      mergedCommit,
      keptWarm: false,
      workerStatus: updatedSubAgent.status,
      ...(unlockedStepCodes ? { unlockedStepCodes } : {}),
    };
  }
}
