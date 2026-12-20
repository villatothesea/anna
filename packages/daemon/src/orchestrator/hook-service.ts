/**
 * Event-driven Automation Hooks Engine.
 * Inspired by huacnlee/noop (MIT) builtin-routines.ts.
 */
import type {
  AnnaServerEvent,
  HookActionType,
  HookEventType,
  HookRuleDTO,
} from "@anna/shared";
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";

const HOOK_TIMEOUT_MS = 15_000;

export class HookService {
  private readonly repos: Repositories;
  private readonly journal: EventJournal;
  private readonly getEndpointEnv?: () => Record<string, string>;
  private unsubscribeJournal: (() => void) | null = null;

  constructor(
    repos: Repositories,
    journal: EventJournal,
    getEndpointEnv?: () => Record<string, string>,
  ) {
    this.repos = repos;
    this.journal = journal;
    this.getEndpointEnv = getEndpointEnv;
  }

  public startListening(): void {
    if (this.unsubscribeJournal) return;
    this.unsubscribeJournal = this.journal.subscribe((ev) => {
      void this.handleJournalEvent(ev);
    });
  }

  public stopListening(): void {
    if (this.unsubscribeJournal) {
      this.unsubscribeJournal();
      this.unsubscribeJournal = null;
    }
  }

  public list(filter?: { scope?: string; projectId?: string }): HookRuleDTO[] {
    return this.repos.hooks.list(filter);
  }

  public upsert(raw: {
    id?: string;
    scope: string;
    projectId?: string | null;
    name: string;
    event: HookEventType;
    actionType: HookActionType;
    targetValue?: string;
    target?: string;
    enabled?: boolean;
  }): HookRuleDTO {
    const isGlobal = raw.scope === "global";
    const projectId = isGlobal ? null : raw.projectId ?? (raw.scope !== "project" ? raw.scope : null);
    const targetValue = (raw.targetValue ?? raw.target ?? "").trim();
    if (!targetValue) {
      throw new AnnaRpcError("INVALID_PARAMS", "Hook targetValue / target is required", JSON_RPC_ERRORS.INVALID_PARAMS);
    }
    return this.repos.hooks.upsert({
      id: raw.id,
      scope: isGlobal ? "global" : "project",
      projectId,
      name: raw.name,
      event: raw.event,
      actionType: raw.actionType,
      targetValue,
      enabled: raw.enabled ?? true,
    });
  }

  public toggle(hookId: string, enabled: boolean): HookRuleDTO {
    const updated = this.repos.hooks.toggle(hookId, enabled);
    if (!updated) {
      throw new AnnaRpcError("NOT_FOUND", `Hook not found: ${hookId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    return updated;
  }

  public delete(hookId: string): { deleted: true; hookId: string } {
    const ok = this.repos.hooks.delete(hookId);
    if (!ok) {
      throw new AnnaRpcError("NOT_FOUND", `Hook not found: ${hookId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    return { deleted: true, hookId };
  }

  public async testHook(hookId: string): Promise<{
    hook: HookRuleDTO;
    status: "ok" | "error";
    output: string;
  }> {
    const hook = this.repos.hooks.getById(hookId);
    if (!hook) {
      throw new AnnaRpcError("NOT_FOUND", `Hook not found: ${hookId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    return this.executeSingleHook(hook, {
      test: true,
      event: hook.event,
      projectId: hook.projectId,
    });
  }

  public async triggerEvent(
    event: HookEventType,
    context: { projectId?: string; payload?: Record<string, unknown> },
  ): Promise<void> {
    const matching = this.repos.hooks.listMatchingEnabled(event, context.projectId);
    if (matching.length === 0) return;

    await Promise.allSettled(
      matching.map((hook) =>
        this.executeSingleHook(hook, {
          event,
          projectId: context.projectId ?? null,
          ...(context.payload ?? {}),
        }),
      ),
    );
  }

  private async handleJournalEvent(ev: AnnaServerEvent): Promise<void> {
    if (ev.transient) return;
    if (ev.type === "decision.created") {
      await this.triggerEvent("decision.created", {
        projectId: ev.projectId,
        payload: ev.payload as unknown as Record<string, unknown>,
      });
    } else if (ev.type === "meeting.concluded") {
      await this.triggerEvent("meeting.concluded", {
        projectId: ev.projectId,
        payload: ev.payload as unknown as Record<string, unknown>,
      });
    } else if (ev.type === "subagent.updated") {
      const sa = ev.payload.subAgent;
      if (sa.status === "review") {
        await this.triggerEvent("subagent.done", {
          projectId: sa.projectId,
          payload: { subAgentId: sa.id, code: sa.code, branch: sa.branch },
        });
      } else if (sa.merged && sa.status === "ok") {
        await this.triggerEvent("worktree.merged", {
          projectId: sa.projectId,
          payload: { subAgentId: sa.id, code: sa.code, mergedCommit: sa.mergedCommit },
        });
      }
    }
  }

  private async executeSingleHook(
    hook: HookRuleDTO,
    contextPayload: Record<string, unknown>,
  ): Promise<{ hook: HookRuleDTO; status: "ok" | "error"; output: string }> {
    let status: "ok" | "error" = "ok";
    let output = "";

    try {
      if (hook.actionType === "shell" || hook.actionType === "powershell") {
        const argv =
          process.platform === "win32"
            ? [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                hook.targetValue,
              ]
            : ["sh", "-c", hook.targetValue];

        const project = hook.projectId ? this.repos.projects.getById(hook.projectId) : null;
        const proc = Bun.spawn(argv, {
          cwd: project?.rootPath ?? process.cwd(),
          env: {
            ...WINDOWS_BASE_AGENT_ENV,
            ...(this.getEndpointEnv ? this.getEndpointEnv() : {}),
            ANNA_HOOK_ID: hook.id,
            ANNA_HOOK_EVENT: hook.event,
            ANNA_HOOK_PAYLOAD: JSON.stringify(contextPayload),
          },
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
        }, HOOK_TIMEOUT_MS);

        const [stdout, stderr, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        clearTimeout(timer);

        output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
        if (timedOut || code !== 0) {
          status = "error";
          if (timedOut) output = `Hook timed out after ${HOOK_TIMEOUT_MS}ms\n${output}`;
        }
      } else if (hook.actionType === "webhook") {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), HOOK_TIMEOUT_MS);
        const res = await fetch(hook.targetValue, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            hookId: hook.id,
            hookName: hook.name,
            event: hook.event,
            timestamp: Date.now(),
            data: contextPayload,
          }),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        output = `HTTP ${res.status} ${(await res.text()).slice(0, 500)}`;
        if (!res.ok) status = "error";
      } else {
        // notify / notification
        output = `[NOTIFY] ${hook.name}: ${hook.targetValue}`;
      }
    } catch (err) {
      status = "error";
      output = err instanceof Error ? err.message : String(err);
    }

    const updated = this.repos.hooks.recordRun(hook.id, status, output) ?? hook;
    this.journal.append({
      type: "hook.executed",
      ...(hook.projectId ? { projectId: hook.projectId } : {}),
      payload: {
        hook: updated,
        status,
        output,
      },
    });

    return { hook: updated, status, output };
  }
}
