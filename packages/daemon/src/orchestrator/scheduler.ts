/**
 * Cron & Heartbeat Scheduler powered by the mature `croner` library (zero hand-rolled Cron parsing!).
 * Enhanced with Scheduled Automations:
 * - Zero-token local shell `precheck_cmd` gate (`skipped_precheck` on non-zero exit)
 * - Windows sleep/reboot `missed_run_grace_minutes` catch-up window
 * - One-shot `once` schedules (auto-delete after successful run; auto-pause on error for retry)
 * - `session_mode` ('fresh' | 'reuse') & `results_to` ('bot' | 'debrief' | 'group:<id>')
 */
import { createHash } from "node:crypto";
import { Cron } from "croner";
import type {
  ScheduleExecutionKind,
  ScheduleResultsTo,
  ScheduleRunDTO,
  ScheduleSessionMode,
  ScheduleTargetKind,
  ScheduleTaskDTO,
  ScheduleTriggerKind,
} from "@anna/shared";
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";

export function hashCommandCron(
  commandCmd: string,
  extra?: { precheckCmd?: string | null; projectId?: string | null; cwd?: string | null },
): string {
  const payload = JSON.stringify([
    commandCmd.trim(),
    (extra?.precheckCmd ?? "").trim(),
    extra?.projectId ?? "",
    (extra?.cwd ?? "").trim().toLowerCase(),
  ]);
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/**
 * R2-P0-03: Strip ALL daemon secret and control-plane env vars (including `ANNA_TOKEN`,
 * `ANNA_ENDPOINT_SCRIPT` pointing to plaintext `endpoint.cmd`, and `ANNA_HOME` pointing to
 * `daemon.json`) before spawning any scheduler shell command (`executePrecheck` / `executeZeroTokenCommand`).
 */
function buildSanitizedCronEnv(
  sched: Pick<ScheduleTaskDTO, "id" | "name">,
): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(WINDOWS_BASE_AGENT_ENV)) {
    const upper = k.toUpperCase();
    if (
      upper === "ANNA_TOKEN" ||
      upper === "ANNA_AUTH_TOKEN" ||
      upper === "ANNA_RELAY_SECRET" ||
      upper === "ANNA_ENDPOINT_SCRIPT" ||
      upper === "ANNA_HOME"
    ) {
      continue;
    }
    cleaned[k] = v;
  }
  cleaned.ANNA_SCHEDULE_ID = sched.id;
  cleaned.ANNA_SCHEDULE_NAME = sched.name;
  return cleaned;
}

export interface SchedulerDeps {
  repos: Repositories;
  journal: EventJournal;
  processRegistry?: ProcessTreeRegistry;
  getEndpointEnv?: () => Record<string, string>;
  dispatchPrompt: (input: {
    targetKind: ScheduleTargetKind;
    projectId: string | null;
    prompt: string;
    scheduleName: string;
    sessionMode: ScheduleSessionMode;
    resultsTo: ScheduleResultsTo;
  }) => Promise<string>;
}

/**
 * Computes next run timestamp (ms) using `croner` for Cron expressions or fixed minute intervals.
 */
export function computeNextRunAt(input: {
  triggerKind: ScheduleTriggerKind;
  cronExpr: string | null;
  intervalMinutes: number | null;
  enabled: boolean;
  fromDate?: Date;
}): number | null {
  if (!input.enabled) return null;
  const base = input.fromDate ?? new Date();

  if (input.triggerKind === "cron") {
    const expr = (input.cronExpr ?? "").trim();
    if (!expr) {
      throw new AnnaRpcError("INVALID_PARAMS", "cronExpr is required for cron trigger", JSON_RPC_ERRORS.INVALID_PARAMS);
    }
    try {
      const job = new Cron(expr, { paused: true });
      const next = job.nextRun(base);
      job.stop();
      return next ? next.getTime() : null;
    } catch (err) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Invalid Cron expression '${expr}': ${err instanceof Error ? err.message : String(err)}`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
  }

  const mins = input.intervalMinutes ?? 30;
  if (!Number.isFinite(mins) || mins <= 0) {
    throw new AnnaRpcError("INVALID_PARAMS", "intervalMinutes must be positive", JSON_RPC_ERRORS.INVALID_PARAMS);
  }
  return base.getTime() + Math.round(mins * 60_000);
}

export class SchedulerService {
  private readonly deps: SchedulerDeps;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
  }

  public start(pollIntervalMs = 10_000): void {
    if (this.timer) return;
    // Immediately evaluate due schedules on boot / resume so missed runs within grace catch up cleanly
    void this.tickOnce();
    this.timer = setInterval(() => {
      void this.tickOnce();
    }, pollIntervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public list(filter?: { targetKind?: ScheduleTargetKind; projectId?: string }): ScheduleTaskDTO[] {
    return this.deps.repos.schedules.list(filter);
  }

  public upsert(raw: {
    id?: string;
    name: string;
    targetKind?: ScheduleTargetKind;
    targetBot?: string;
    projectId?: string | null;
    triggerKind?: ScheduleTriggerKind;
    cronExpr?: string | null;
    intervalMinutes?: number | null;
    expression?: string;
    prompt: string;
    enabled?: boolean;
    precheckCmd?: string | null;
    precheckTimeoutSec?: number;
    missedRunGraceMinutes?: number;
    once?: boolean;
    sessionMode?: ScheduleSessionMode;
    resultsTo?: string;
    kind?: ScheduleExecutionKind;
    commandCmd?: string | null;
    approveCommand?: boolean;
    /** Security lock: MCP / Bot callers are STRICTLY forbidden from creating/modifying `kind: "command"` schedules. */
    callerSource?: "local_human" | "mcp" | "remote";
  }): ScheduleTaskDTO {
    const existing = raw.id ? this.deps.repos.schedules.getById(raw.id) : null;
    const requestedKind: ScheduleExecutionKind = raw.kind ?? existing?.kind ?? "agent";
    const isCommandCron = requestedKind === "command" || existing?.kind === "command";
    const nextPrecheckCmd =
      raw.precheckCmd !== undefined ? (raw.precheckCmd?.trim() || null) : (existing?.precheckCmd?.trim() || null);
    const touchesPrecheck =
      Boolean(nextPrecheckCmd) ||
      (raw.precheckCmd !== undefined && raw.precheckCmd !== (existing?.precheckCmd ?? null)) ||
      Boolean(existing?.precheckCmd?.trim());
    if ((isCommandCron || touchesPrecheck) && raw.callerSource === "mcp") {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "Security Lock: Agents/MCP tools are strictly forbidden from creating or modifying command-type Cron or precheckCmd shell commands.",
        JSON_RPC_ERRORS.FORBIDDEN,
        { code: "COMMAND_CRON_FORBIDDEN_FOR_AGENT" },
      );
    }
    let targetKind: ScheduleTargetKind = raw.targetKind ?? "anna";
    let projectId: string | null = raw.projectId ?? null;
    if (raw.targetBot) {
      if (raw.targetBot === "anna") {
        targetKind = "anna";
        projectId = null;
      } else {
        targetKind = "project";
        projectId = raw.targetBot;
      }
    }
    if (targetKind === "project" && !projectId) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "projectId is required when targetKind is 'project'",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const triggerKind: ScheduleTriggerKind = raw.triggerKind ?? "interval";
    let cronExpr: string | null = raw.cronExpr ?? null;
    let intervalMinutes: number | null = raw.intervalMinutes ?? null;

    if (raw.expression) {
      if (triggerKind === "cron") {
        cronExpr = cronExpr ?? raw.expression.trim();
      } else if (intervalMinutes === null) {
        const m = raw.expression.match(/(\d+)\s*([mh])?/i);
        if (m) {
          const val = Number(m[1]);
          intervalMinutes = m[2]?.toLowerCase() === "h" ? val * 60 : val;
        } else {
          intervalMinutes = 30;
        }
      }
    }
    if (triggerKind === "interval" && intervalMinutes === null) {
      intervalMinutes = 30;
    }

    const enabled = raw.enabled ?? true;
    const nextRunAt = computeNextRunAt({
      triggerKind,
      cronExpr,
      intervalMinutes,
      enabled,
    });

    const resultsTo: ScheduleResultsTo = raw.resultsTo === "debrief" ? "debrief" : "bot";
    const cmdText = raw.commandCmd?.trim() || existing?.commandCmd || null;
    if (requestedKind === "command" && !cmdText) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "commandCmd is required when schedule kind is 'command'",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const targetProject = projectId ? this.deps.repos.projects.getById(projectId) : null;
    const resolvedCwd = targetProject?.rootPath ?? process.cwd();
    const hasShellExecution = requestedKind === "command" || Boolean(nextPrecheckCmd);
    const cmdDigest = hasShellExecution
      ? hashCommandCron(cmdText ?? "", {
          precheckCmd: nextPrecheckCmd,
          projectId,
          cwd: resolvedCwd,
        })
      : null;
    // R2-P0-03: Fail-Closed when callerSource is omitted (must explicitly be "local_human")
    const isLocalHuman = raw.callerSource === "local_human";
    const isHumanApproved =
      hasShellExecution &&
      isLocalHuman &&
      (requestedKind === "command" ? raw.approveCommand === true : true);
    const sameApprovedDigest =
      hasShellExecution &&
      Boolean(
        existing?.approvedCommandSha256 &&
          cmdDigest &&
          existing.approvedCommandSha256 === cmdDigest &&
          !existing.requiresHumanConfirmation,
      );
    const requiresHumanConfirmation = hasShellExecution
      ? !(isHumanApproved || sameApprovedDigest)
      : false;
    const approvedCommandSha256 = hasShellExecution
      ? isHumanApproved
        ? cmdDigest
        : sameApprovedDigest
          ? existing!.approvedCommandSha256!
          : null
      : null;

    return this.deps.repos.schedules.upsert({
      id: raw.id,
      name: raw.name,
      targetKind,
      projectId,
      triggerKind,
      cronExpr,
      intervalMinutes,
      prompt: raw.prompt,
      enabled,
      precheckCmd: nextPrecheckCmd,
      precheckTimeoutSec: raw.precheckTimeoutSec ?? 60,
      missedRunGraceMinutes: raw.missedRunGraceMinutes ?? 30,
      once: raw.once ?? false,
      sessionMode: raw.sessionMode === "reuse" ? "reuse" : "fresh",
      resultsTo,
      nextRunAt,
      kind: requestedKind,
      commandCmd: cmdText,
      approvedCommandSha256,
      requiresHumanConfirmation,
    });
  }

  /** Human-only confirmation unlocking a pending or externally mutated command/precheck Cron. */
  public confirmCommand(scheduleId: string): ScheduleTaskDTO {
    const sched = this.deps.repos.schedules.getById(scheduleId);
    if (!sched) {
      throw new AnnaRpcError("NOT_FOUND", `Schedule not found: ${scheduleId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const hasShell = sched.kind === "command" || Boolean(sched.precheckCmd?.trim());
    if (!hasShell || (sched.kind === "command" && !sched.commandCmd?.trim())) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Schedule '${scheduleId}' has no command or precheck shell script to confirm`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const project = sched.projectId ? this.deps.repos.projects.getById(sched.projectId) : null;
    const resolvedCwd = project?.rootPath ?? process.cwd();
    const digest = hashCommandCron(sched.commandCmd ?? "", {
      precheckCmd: sched.precheckCmd,
      projectId: sched.projectId,
      cwd: resolvedCwd,
    });
    const updated = this.deps.repos.schedules.setCommandConfirmation(sched.id, digest, false);
    if (!updated) {
      throw new AnnaRpcError("NOT_FOUND", `Schedule not found: ${scheduleId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    return updated;
  }

  private async executeZeroTokenCommand(sched: ScheduleTaskDTO): Promise<{
    ok: boolean;
    exitCode: number;
    output: string;
  }> {
    const cmd = (sched.commandCmd ?? "").trim();
    const timeoutMs = Math.max(5_000, Math.min(600_000, (sched.precheckTimeoutSec || 60) * 1000));
    const project = sched.projectId ? this.deps.repos.projects.getById(sched.projectId) : null;
    const argv =
      process.platform === "win32"
        ? ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmd]
        : ["sh", "-c", cmd];
    const jobKey = `cron-cmd:${sched.id}`;
    const proc = Bun.spawn(argv, {
      cwd: project?.rootPath ?? process.cwd(),
      env: buildSanitizedCronEnv(sched),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    this.deps.processRegistry?.attach(jobKey, proc.pid);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        void this.deps.processRegistry?.kill(jobKey);
        proc.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);
    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
      if (timedOut) {
        return { ok: false, exitCode: 124, output: `Command timed out after ${timeoutMs}ms` };
      }
      return { ok: code === 0, exitCode: code, output: combined || `exit ${code}` };
    } finally {
      clearTimeout(timer);
      this.deps.processRegistry?.untrack(jobKey, proc.pid);
    }
  }

  public toggle(scheduleId: string, enabled: boolean): ScheduleTaskDTO {
    const existing = this.deps.repos.schedules.getById(scheduleId);
    if (!existing) {
      throw new AnnaRpcError("NOT_FOUND", `Schedule not found: ${scheduleId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const nextRunAt = computeNextRunAt({
      triggerKind: existing.triggerKind,
      cronExpr: existing.cronExpr,
      intervalMinutes: existing.intervalMinutes,
      enabled,
    });
    return this.deps.repos.schedules.toggle(scheduleId, enabled, nextRunAt)!;
  }

  public delete(scheduleId: string): { deleted: true; scheduleId: string } {
    const existing = this.deps.repos.schedules.getById(scheduleId);
    if (!existing) {
      throw new AnnaRpcError("NOT_FOUND", `Schedule not found: ${scheduleId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const ok = this.deps.repos.schedules.delete(scheduleId);
    if (!ok) {
      throw new AnnaRpcError("NOT_FOUND", `Schedule not found: ${scheduleId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    this.deps.journal.append({
      type: "schedule.deleted",
      ...(existing.projectId ? { projectId: existing.projectId } : {}),
      payload: {
        scheduleId,
        reason: "manual",
      },
    });
    return { deleted: true, scheduleId };
  }

  public listRuns(scheduleId: string, limit = 30): ScheduleRunDTO[] {
    return this.deps.repos.schedules.listRuns(scheduleId, limit);
  }

  private async executePrecheck(
    sched: ScheduleTaskDTO,
  ): Promise<{ passed: boolean; exitCode: number; output: string }> {
    const cmd = (sched.precheckCmd ?? "").trim();
    if (!cmd) return { passed: true, exitCode: 0, output: "" };

    const timeoutMs = Math.max(1, sched.precheckTimeoutSec ?? 60) * 1000;
    const project = sched.projectId ? this.deps.repos.projects.getById(sched.projectId) : null;
    const argv =
      process.platform === "win32"
        ? ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmd]
        : ["sh", "-c", cmd];

    const jobKey = `cron-precheck:${sched.id}`;
    try {
      const proc = Bun.spawn(argv, {
        cwd: project?.rootPath ?? process.cwd(),
        env: buildSanitizedCronEnv(sched),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      this.deps.processRegistry?.attach(jobKey, proc.pid);

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          void this.deps.processRegistry?.kill(jobKey);
          proc.kill();
        } catch {
          // ignore
        }
      }, timeoutMs);

      try {
        const [stdout, stderr, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);

        const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
        if (timedOut) {
          return {
            passed: false,
            exitCode: 124,
            output: `Precheck timed out after ${sched.precheckTimeoutSec}s${combined ? `: ${combined}` : ""}`,
          };
        }
        return {
          passed: code === 0,
          exitCode: code,
          output: combined || `exit ${code}`,
        };
      } finally {
        clearTimeout(timer);
        this.deps.processRegistry?.untrack(jobKey, proc.pid);
      }
    } catch (err) {
      return {
        passed: false,
        exitCode: 1,
        output: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async runNow(scheduleId: string): Promise<{
    schedule: ScheduleTaskDTO;
    run: ScheduleRunDTO;
    deleted?: boolean;
  }> {
    const sched = this.deps.repos.schedules.getById(scheduleId);
    if (!sched) {
      throw new AnnaRpcError("NOT_FOUND", `Schedule not found: ${scheduleId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const startedRun = this.deps.repos.schedules.startRun(sched.id);

    // P0-03: Enforce bound SHA-256 human confirmation lock BEFORE running ANY shell command
    // (covers both `precheckCmd` and `kind === "command"`, bound to commandCmd + precheckCmd + projectId + cwd).
    const hasShellExecution =
      sched.kind === "command" || Boolean(sched.precheckCmd && sched.precheckCmd.trim().length > 0);
    if (hasShellExecution) {
      const cmdText = (sched.commandCmd ?? "").trim();
      const project = sched.projectId ? this.deps.repos.projects.getById(sched.projectId) : null;
      const resolvedCwd = project?.rootPath ?? process.cwd();
      const actualDigest = hashCommandCron(cmdText, {
        precheckCmd: sched.precheckCmd,
        projectId: sched.projectId,
        cwd: resolvedCwd,
      });
      const missingCommand = sched.kind === "command" && !cmdText;
      const digestMismatch =
        missingCommand ||
        !sched.approvedCommandSha256 ||
        sched.approvedCommandSha256 !== actualDigest;
      if (sched.requiresHumanConfirmation || digestMismatch) {
        this.deps.repos.schedules.setCommandConfirmation(
          sched.id,
          sched.approvedCommandSha256 ?? null,
          true,
        );
        const nextRunAt = sched.once
          ? null
          : computeNextRunAt({
              triggerKind: sched.triggerKind,
              cronExpr: sched.cronExpr,
              intervalMinutes: sched.intervalMinutes,
              enabled: sched.enabled,
            });
        const finished = this.deps.repos.schedules.finishRun(
          sched.id,
          startedRun.id,
          "error",
          "COMMAND_CRON_AWAITING_CONFIRMATION: Command/precheck Cron requires human confirmation (unapproved or modified). Call schedule.confirmCommand to unlock.",
          nextRunAt,
          { disableAfterRun: sched.once },
        );
        this.deps.journal.append({
          type: "schedule.triggered",
          ...(sched.projectId ? { projectId: sched.projectId } : {}),
          payload: {
            schedule: finished.schedule,
            run: finished.run,
          },
        });
        return finished;
      }
    }

    // Zero-token precheck gate: only exit code 0 wakes AI Bot
    if (sched.precheckCmd && sched.precheckCmd.trim().length > 0) {
      const pre = await this.executePrecheck(sched);
      if (!pre.passed) {
        const nextRunAt = computeNextRunAt({
          triggerKind: sched.triggerKind,
          cronExpr: sched.cronExpr,
          intervalMinutes: sched.intervalMinutes,
          enabled: sched.enabled,
        });
        const finished = this.deps.repos.schedules.finishRun(
          sched.id,
          startedRun.id,
          "skipped_precheck",
          `[precheck exit ${pre.exitCode}] ${pre.output}`,
          nextRunAt,
          { disableAfterRun: false },
        );
        this.deps.journal.append({
          type: "schedule.triggered",
          ...(sched.projectId ? { projectId: sched.projectId } : {}),
          payload: {
            schedule: finished.schedule,
            run: finished.run,
          },
        });
        return finished;
      }
    }

    let status: "ok" | "error" = "ok";
    let outputSummary = "";

    try {
      if (sched.kind === "command") {
        const cmdRes = await this.executeZeroTokenCommand(sched);
        status = cmdRes.ok ? "ok" : "error";
        outputSummary = `[0-token command exit ${cmdRes.exitCode}] ${cmdRes.output}`;
      } else {
        outputSummary = await this.deps.dispatchPrompt({
          targetKind: sched.targetKind,
          projectId: sched.projectId,
          prompt: sched.prompt,
          scheduleName: sched.name,
          sessionMode: sched.sessionMode,
          resultsTo: sched.resultsTo,
        });
      }
    } catch (err) {
      status = "error";
      outputSummary = err instanceof Error ? err.message : String(err);
    }

    const shouldDisableOnce = sched.once;
    const shouldAutoDeleteOnce = sched.once && status === "ok";
    const nextRunAt = shouldDisableOnce
      ? null
      : computeNextRunAt({
          triggerKind: sched.triggerKind,
          cronExpr: sched.cronExpr,
          intervalMinutes: sched.intervalMinutes,
          enabled: sched.enabled,
        });

    // Guard against concurrent deletion while `dispatchPrompt` was awaiting
    if (!this.deps.repos.schedules.getById(sched.id)) {
      const syntheticSchedule: ScheduleTaskDTO = {
        ...sched,
        enabled: false,
        nextRunAt: null,
        lastStatus: status,
        runCount: sched.runCount + 1,
      };
      const syntheticRun: ScheduleRunDTO = {
        ...startedRun,
        status,
        outputSummary: outputSummary.slice(0, 2000),
        finishedAt: Date.now(),
      };
      return { schedule: syntheticSchedule, run: syntheticRun, deleted: true };
    }

    const finished = this.deps.repos.schedules.finishRun(
      sched.id,
      startedRun.id,
      status,
      outputSummary,
      nextRunAt,
      { disableAfterRun: shouldDisableOnce },
    );

    this.deps.journal.append({
      type: "schedule.triggered",
      ...(sched.projectId ? { projectId: sched.projectId } : {}),
      payload: {
        schedule: finished.schedule,
        run: finished.run,
        ...(shouldAutoDeleteOnce ? { deleted: true } : {}),
      },
    });

    if (shouldAutoDeleteOnce) {
      const removed = this.deps.repos.schedules.delete(sched.id);
      if (removed) {
        this.deps.journal.append({
          type: "schedule.deleted",
          ...(sched.projectId ? { projectId: sched.projectId } : {}),
          payload: {
            scheduleId: sched.id,
            reason: "once_completed",
          },
        });
      }
      return { ...finished, deleted: true };
    }

    return finished;
  }

  public async tickOnce(nowMs = Date.now()): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    let triggered = 0;
    try {
      const due = this.deps.repos.schedules.listDue(nowMs);
      for (const sched of due) {
        const scheduledAt = sched.nextRunAt ?? nowMs;
        const lateMs = Math.max(0, nowMs - scheduledAt);
        const graceMs = Math.max(0, sched.missedRunGraceMinutes ?? 30) * 60_000;

        if (lateMs > graceMs) {
          // Missed run exceeded grace window (e.g., PC resumed after long sleep) -> skip cleanly without spamming
          const nextFuture = sched.once
            ? null
            : computeNextRunAt({
                triggerKind: sched.triggerKind,
                cronExpr: sched.cronExpr,
                intervalMinutes: sched.intervalMinutes,
                enabled: sched.enabled,
                fromDate: new Date(nowMs),
              });
          if (sched.once) {
            this.deps.repos.schedules.toggle(sched.id, false, null);
          } else {
            this.deps.repos.schedules.setNextRunAt(sched.id, nextFuture);
          }
          continue;
        }

        await this.runNow(sched.id);
        triggered++;
      }
    } finally {
      this.ticking = false;
    }
    return triggered;
  }
}
