import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { UpsertPlanStepInput } from "../db/repos/plan.repo.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import { detectParallelScopeOverlaps } from "../worktree/scope-fence.ts";
import { normalizeTaskIntentTitle } from "./task-title.ts";

export interface PlanServiceDeps {
  sqlite: AnnaSqlite;
  repos: Repositories;
  journal: EventJournal;
  /** Optional override for checking whether a sub-agent's dependencies are satisfied. */
  areDependenciesSatisfied?: (projectId: string, dependsOn: string[]) => boolean;
}

/**
 * Headless domain service for project execution plans (DAG creation, versioning,
 * scope-overlap analysis, and automatic unlocking of dependent plan steps & queued workers).
 * Completely decoupled from any LLM / Captain turn execution.
 */
export class PlanService {
  private readonly deps: PlanServiceDeps;
  private dependencyChecker?: (projectId: string, dependsOn: string[]) => boolean;

  constructor(deps: PlanServiceDeps) {
    this.deps = deps;
    this.dependencyChecker = deps.areDependenciesSatisfied;
  }

  public setDependencyChecker(
    checker: (projectId: string, dependsOn: string[]) => boolean,
  ): void {
    this.dependencyChecker = checker;
  }

  private areDependenciesSatisfied(projectId: string, dependsOn: string[]): boolean {
    if (this.dependencyChecker) {
      return this.dependencyChecker(projectId, dependsOn);
    }
    if (dependsOn.length === 0) return true;
    const allAgents = this.deps.repos.subAgents.list({ projectId, includeArchived: true });
    const activePlan = this.deps.repos.plans.getActivePlan(projectId);
    const planSteps = activePlan ? this.deps.repos.plans.getStepsByPlan(activePlan.id) : [];

    for (const dep of dependsOn) {
      const depAgent = allAgents.find((a) => a.id === dep || a.code === dep);
      if (depAgent) {
        if (!["review", "ok"].includes(depAgent.status) && !depAgent.merged) {
          return false;
        }
        continue;
      }
      const depStep = planSteps.find((s) => s.id === dep || s.stepCode === dep);
      if (depStep) {
        if (!["review", "merged"].includes(depStep.status)) {
          return false;
        }
        continue;
      }
    }
    return true;
  }

  public upsertPlan(input: {
    projectId: string;
    title: string;
    goalPrompt: string;
    steps: UpsertPlanStepInput[];
  }) {
    const normalizedSteps = input.steps.map((s) => ({
      ...s,
      title: normalizeTaskIntentTitle(s.title, s.stepCode),
    }));

    const overlaps = detectParallelScopeOverlaps(
      normalizedSteps.map((s) => ({
        stepCode: s.stepCode,
        allowedPaths: s.allowedPaths ?? ["**"],
        dependsOn: s.dependsOn ?? [],
      })),
    );

    const res = this.deps.sqlite.transaction(() => {
      const created = this.deps.repos.plans.upsertPlan({
        ...input,
        steps: normalizedSteps,
      });
      this.deps.journal.append({
        type: "plan.updated",
        projectId: input.projectId,
        payload: {
          plan: created.plan,
          steps: created.steps,
        },
      });
      return created;
    });

    return { ...res, scopeOverlapWarnings: overlaps };
  }

  /**
   * Checks queued plan_steps & queued sub_agents whose dependencies are now satisfied
   * and transitions / unlocks them automatically.
   */
  public async unlockReadySteps(projectId: string): Promise<{
    unlockedStepIds: string[];
    unlockedStepCodes: string[];
    unlockedAgentIds: string[];
  }> {
    const unlockedStepIds: string[] = [];
    const unlockedStepCodes: string[] = [];
    const unlockedAgentIds: string[] = [];

    const activePlan = this.deps.repos.plans.getActivePlan(projectId);
    if (activePlan) {
      const steps = this.deps.repos.plans.getStepsByPlan(activePlan.id);
      const completedStepIds = new Set(
        steps.filter((s) => s.status === "merged" || s.status === "review").map((s) => s.id),
      );
      const completedStepCodes = new Set(
        steps.filter((s) => s.status === "merged" || s.status === "review").map((s) => s.stepCode),
      );

      for (const step of steps) {
        if (step.status !== "queued") continue;
        const satisfied = step.dependsOn.every(
          (dep) => completedStepIds.has(dep) || completedStepCodes.has(dep),
        );
        if (satisfied) {
          this.deps.repos.plans.updateStep(step.id, { status: "ready" });
          unlockedStepIds.push(step.id);
          unlockedStepCodes.push(step.stepCode);
        }
      }

      if (unlockedStepIds.length > 0) {
        this.deps.journal.append({
          type: "plan.updated",
          projectId,
          payload: {
            plan: activePlan,
            steps: this.deps.repos.plans.getStepsByPlan(activePlan.id),
          },
        });
      }
    }

    const agents = this.deps.repos.subAgents.list({ projectId });
    for (const sa of agents) {
      if (sa.status === "queued" && sa.dependsOn.length > 0) {
        if (this.areDependenciesSatisfied(projectId, sa.dependsOn)) {
          const updated = this.deps.repos.subAgents.update(sa.id, { status: "running" })!;
          this.deps.journal.append({
            type: "subagent.updated",
            projectId: updated.projectId,
            subAgentId: updated.id,
            payload: { subAgent: updated },
          });
          unlockedAgentIds.push(updated.id);
        }
      }
    }

    return { unlockedStepIds, unlockedStepCodes, unlockedAgentIds };
  }
}
