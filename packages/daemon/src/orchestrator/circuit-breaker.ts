import { AnnaRpcError, JSON_RPC_ERRORS, type CliDriverId } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import type { DecisionGate } from "./decision-gate.ts";

export class CircuitBreaker {
  private readonly sqlite: AnnaSqlite;
  private readonly repos: Repositories;
  private readonly journal: EventJournal;
  private readonly decisionGate: DecisionGate;
  private abortAllTurnsFn?: () => Promise<string[]>;

  constructor(
    sqlite: AnnaSqlite,
    repos: Repositories,
    journal: EventJournal,
    decisionGate: DecisionGate,
  ) {
    this.sqlite = sqlite;
    this.repos = repos;
    this.journal = journal;
    this.decisionGate = decisionGate;
  }

  public setAbortAllTurnsHandler(fn: () => Promise<string[]>): void {
    this.abortAllTurnsFn = fn;
  }

  public isActive(): boolean {
    return this.repos.settings.get().breakerActive;
  }

  /**
   * Returns true ONLY when budget control is explicitly enabled AND `cliDriver`
   * is included in `settings.budgetCliDrivers`. Subscription CLIs omitted from
   * `budgetCliDrivers` are never accounted into or tripped by budget limits.
   */
  public isBudgetEnforcedForCli(cliDriver?: CliDriverId | null): boolean {
    if (!cliDriver) return false;
    const settings = this.repos.settings.getFullSettings();
    if (!settings.budgetControlEnabled) return false;
    return settings.budgetCliDrivers.includes(cliDriver);
  }

  public assertNotTripped(projectId?: string, cliDriver?: CliDriverId): void {
    if (this.isActive()) {
      throw new AnnaRpcError(
        "BREAKER_ACTIVE",
        "Global circuit breaker is active. Resume system before dispatching new turns.",
        JSON_RPC_ERRORS.BREAKER_ACTIVE,
      );
    }

    const settings = this.repos.settings.getFullSettings();
    if (!settings.budgetControlEnabled || settings.budgetCliDrivers.length === 0) {
      return;
    }

    const effectiveCli: CliDriverId | undefined =
      cliDriver ??
      (projectId ? this.repos.projects.getById(projectId)?.orchestratorCli : undefined) ??
      settings.annaCliDriver;
    if (!effectiveCli || !settings.budgetCliDrivers.includes(effectiveCli)) {
      return;
    }

    // Per-project budget ceilings have been permanently abolished: only the opt-in global budget
    // threshold (`budgetControlEnabled` + `budgetCliDrivers`) can trip `BUDGET_EXCEEDED`.
    const globalLimit = settings.globalBudgetLimitUsd ?? settings.globalBudgetUsd;
    const totalCostUsd = this.repos.projects.getTotalCostUsd();
    if (Number.isFinite(globalLimit) && globalLimit > 0 && totalCostUsd >= globalLimit) {
      throw new AnnaRpcError(
        "BUDGET_EXCEEDED",
        `Global budget limit reached ($${totalCostUsd.toFixed(2)} / $${globalLimit.toFixed(2)})`,
        JSON_RPC_ERRORS.BUDGET_EXCEEDED,
      );
    }
  }

  public async toggle(active: boolean): Promise<{
    breakerActive: boolean;
    pausedAgentIds: string[];
  }> {
    let pausedAgentIds: string[] = [];
    if (active && this.abortAllTurnsFn) {
      pausedAgentIds = await this.abortAllTurnsFn();
    }

    this.sqlite.transaction(() => {
      this.repos.settings.setBreakerActive(active);
      this.repos.settings.setAnnaStatus(active ? "paused" : "idle");
      this.journal.append({
        type: "system.breakerChanged",
        payload: {
          breakerActive: active,
          pausedAgentIds,
        },
      });
    });

    return { breakerActive: active, pausedAgentIds };
  }

  /**
   * Records cost and evaluates budget fuse ONLY when `budgetControlEnabled === true`
   * and the effective CLI driver is included in `budgetCliDrivers`.
   * Returns true if the cost was accounted into budget tracking, false if skipped.
   */
  public recordCost(
    projectId: string,
    deltaUsd: number,
    subAgentId?: string,
    cliDriver?: CliDriverId,
  ): boolean {
    if (!Number.isFinite(deltaUsd) || deltaUsd <= 0) return false;

    const settings = this.repos.settings.getFullSettings();
    if (!settings.budgetControlEnabled) return false;

    const resolvedCli =
      cliDriver ??
      (subAgentId ? this.repos.subAgents.getById(subAgentId)?.cliDriver : undefined) ??
      this.repos.projects.getById(projectId)?.orchestratorCli;
    if (!resolvedCli || !settings.budgetCliDrivers.includes(resolvedCli)) {
      return false;
    }

    const { totalCostUsd } = this.sqlite.transaction(() => {
      const totals = this.repos.projects.addCost(projectId, deltaUsd);
      if (subAgentId) {
        const sa = this.repos.subAgents.getById(subAgentId);
        if (sa) {
          this.repos.subAgents.update(subAgentId, {
            costSpentUsd: sa.costSpentUsd + deltaUsd,
          });
        }
      }
      this.journal.append({
        type: "system.costUpdated",
        projectId,
        ...(subAgentId ? { subAgentId } : {}),
        payload: {
          projectId,
          projectCostUsd: totals.projectCostUsd,
          totalCostUsd: totals.totalCostUsd,
        },
      });
      return totals;
    });

    // Per-project budget limits are abolished: only evaluate the opt-in global budget ceiling.
    const project = this.repos.projects.getById(projectId);
    const globalLimit = settings.globalBudgetLimitUsd ?? settings.globalBudgetUsd;
    const hitGlobalLimit =
      Number.isFinite(globalLimit) && globalLimit > 0 && totalCostUsd >= globalLimit;

    if (project && hitGlobalLimit) {
      const pending = this.repos.decisions
        .listPending(projectId)
        .some((c) => c.sourceKind === "budget_fuse");
      if (!pending) {
        this.decisionGate.createCard({
          projectId,
          subAgentId: subAgentId ?? null,
          sourceKind: "budget_fuse",
          category: "全局预算熔断",
          riskLevel: "high",
          title: `全局预算已触达上限 ($${totalCostUsd.toFixed(2)} / $${globalLimit.toFixed(2)})`,
          description: `受控 CLI (${resolvedCli}) 累计费用已触达全局预算上限。请选择是否临时追加 $5.00 全局预算继续推进，或保持暂停。`,
          options: [
            { id: "raise_global_budget_5", label: "全局提额 +$5.00 继续", sub: "将全局预算上限上调 $5 并恢复推进", rec: true },
            { id: "keep_paused", label: "保持暂停", sub: "暂停自动派单，等待人工检视" },
          ],
        });
      }
    }

    return true;
  }
}
