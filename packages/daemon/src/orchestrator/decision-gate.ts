/**
 * Persistent One-Tap Decision Gate with cross-restart --resume recovery.
 */
import {
  AnnaRpcError,
  DECISION_ACTION_HINT_MAX_LENGTH,
  JSON_RPC_ERRORS,
  type DecisionActionKind,
  type DecisionApprovalBindingDTO,
  type DecisionCardDTO,
  type DecisionKind,
  type DecisionOptionDTO,
  type DecisionRiskLevel,
  type DecisionRiskPreviewDTO,
  type DecisionSourceKind,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import {
  analyzeHighRiskOperation,
  maxRiskLevel,
  validateExternalActionUrl,
} from "./risk-preview.ts";

export interface DecisionResolution {
  decisionId: string;
  chosenOptionId: string;
  chosenLabel: string;
  memoryVersion: number;
  autoTrusted?: boolean;
}

export interface RequestDecisionInput {
  projectId: string;
  subAgentId?: string | null;
  sourceKind: DecisionSourceKind;
  category: string;
  riskLevel?: DecisionRiskLevel;
  title: string;
  description: string;
  commandPreview?: string | null;
  kind?: DecisionKind;
  actionHint?: string | null;
  actionKind?: DecisionActionKind;
  externalUrl?: string | null;
  actionInstructions?: string | null;
  riskPreview?: DecisionRiskPreviewDTO | null;
  rawToolInput?: unknown;
  options: DecisionOptionDTO[];
  trustFingerprint?: string | null;
  approvalBinding?: DecisionApprovalBindingDTO | null;
}

interface DeferredDecision {
  resolve: (res: DecisionResolution) => void;
  reject: (err: Error) => void;
}

export class DecisionGate {
  private readonly sqlite: AnnaSqlite;
  private readonly repos: Repositories;
  private readonly journal: EventJournal;
  private readonly waiters = new Map<string, DeferredDecision>();
  private onResumeAfterRestart?: (
    card: DecisionCardDTO,
    resolution: DecisionResolution,
    options?: { skipAnnaWake?: boolean },
  ) => Promise<void>;
  private onDecisionResolvedHook?: (
    card: DecisionCardDTO,
    resolution: DecisionResolution,
    options?: { awaitSideEffects?: boolean },
  ) => Promise<void>;

  constructor(sqlite: AnnaSqlite, repos: Repositories, journal: EventJournal) {
    this.sqlite = sqlite;
    this.repos = repos;
    this.journal = journal;
  }

  public setResumeAfterRestartHandler(
    fn: (
      card: DecisionCardDTO,
      resolution: DecisionResolution,
      options?: { skipAnnaWake?: boolean },
    ) => Promise<void>,
  ): void {
    this.onResumeAfterRestart = fn;
  }

  public setDecisionResolvedHook(
    fn: (
      card: DecisionCardDTO,
      resolution: DecisionResolution,
      options?: { awaitSideEffects?: boolean },
    ) => Promise<void>,
  ): void {
    this.onDecisionResolvedHook = fn;
  }

  /**
   * Create a persistent pending decision card (or auto-approve via project_trust_rules)
   * without suspending. Used by merge conflicts, stall alerts, and budget fuses.
   */
  public createCard(input: RequestDecisionInput): {
    autoApproved: boolean;
    card?: DecisionCardDTO;
    resolution?: DecisionResolution;
  } {
    const project = this.repos.projects.getById(input.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${input.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    if (
      input.trustFingerprint &&
      this.repos.decisions.hasTrustRule(input.projectId, input.trustFingerprint)
    ) {
      const rec =
        input.options.find((o) => o.rec) ??
        input.options[0] ?? { id: "approve", label: "Auto-trusted", sub: "" };
      return {
        autoApproved: true,
        resolution: {
          decisionId: "AUTO_TRUSTED",
          chosenOptionId: rec.id,
          chosenLabel: rec.label,
          memoryVersion: project.memoryVersion,
          autoTrusted: true,
        },
      };
    }

    const kind: DecisionKind = input.kind === "user_action" ? "user_action" : "decision";
    const actionKind: DecisionActionKind =
      input.actionKind ?? (kind === "user_action" ? "human_action" : "decision");
    const normalizedActionHint =
      typeof input.actionHint === "string" && input.actionHint.trim().length > 0
        ? input.actionHint.trim().slice(0, DECISION_ACTION_HINT_MAX_LENGTH)
        : null;
    const effectiveOptions: DecisionOptionDTO[] =
      input.options.length > 0
        ? input.options
        : kind === "user_action"
          ? [
              {
                id: "continue",
                label: "我已处理，继续",
                sub: normalizedActionHint
                  ? `已完成「${normalizedActionHint}」，继续执行后续流程`
                  : "已完成人工处理，继续执行后续流程",
                rec: true,
              },
              {
                id: "cancel",
                label: "暂不处理 / 跳过",
                sub: "暂不执行该外部操作并告知 Agent",
              },
            ]
          : input.options;
    const validatedUrl =
      input.externalUrl !== undefined && input.externalUrl !== null && input.externalUrl.trim() !== ""
        ? validateExternalActionUrl(input.externalUrl)
        : null;
    if (actionKind === "external_link" && !validatedUrl) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "externalUrl (http:// or https://) is required when actionKind='external_link'",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const analysis = analyzeHighRiskOperation({
      title: input.title,
      description: input.description,
      commandPreview: input.commandPreview,
      rawToolInput: input.rawToolInput,
      existingPreview: input.riskPreview,
    });
    const effectiveRiskLevel: DecisionRiskLevel = analysis.hasHighRiskSignals
      ? maxRiskLevel(input.riskLevel ?? "medium", analysis.recommendedRiskLevel)
      : (input.riskLevel ?? "medium");
    const effectiveRiskPreview: DecisionRiskPreviewDTO | null =
      input.riskPreview ||
      analysis.hasHighRiskSignals ||
      Boolean(analysis.preview.command) ||
      Boolean(analysis.preview.targetPaths?.length)
        ? analysis.preview
        : null;

    const subAgent = input.subAgentId ? this.repos.subAgents.getById(input.subAgentId) : null;
    const decisionId = this.repos.decisions.nextDecisionId();
    const recommended = effectiveOptions.find((o) => o.rec)?.id ?? effectiveOptions[0]?.id ?? null;
    const fromLabel = subAgent ? `来自 ${subAgent.code}` : `来自 ANNA · ${project.name}`;
    const kindPrefix =
      kind === "user_action"
        ? "USER ACTION"
        : actionKind === "human_action"
          ? "HUMAN ACTION"
          : actionKind === "external_link"
            ? "EXTERNAL LINK"
            : "DECISION";
    const kicker = `${kindPrefix} #${decisionId} · ${input.category} · ${fromLabel}`;

    const mdSections: string[] = [`**${input.title}**`, "", input.description];
    if (normalizedActionHint) {
      mdSections.push("", `**待人工处理**：${normalizedActionHint}`);
    }
    if (input.actionInstructions?.trim() && input.actionInstructions.trim() !== normalizedActionHint) {
      mdSections.push("", `**人工操作指引**：\n${input.actionInstructions.trim()}`);
    }
    if (validatedUrl) {
      mdSections.push("", `**外部链接**：[${validatedUrl}](${validatedUrl})`);
    }
    if (effectiveRiskPreview?.riskReasons?.length) {
      mdSections.push(
        "",
        `**高危预览 (${effectiveRiskLevel.toUpperCase()})**：${effectiveRiskPreview.riskReasons.join("；")}` +
          (effectiveRiskPreview.blastRadius ? `（影响范围：${effectiveRiskPreview.blastRadius}）` : ""),
      );
    }
    const renderedContentMd = mdSections.join("\n");

    const card = this.sqlite.transaction(() => {
      const placeholderSeq = this.journal.getLatestSeqId() + 1;
      const created = this.repos.decisions.create({
        id: decisionId,
        seqId: placeholderSeq,
        projectId: project.id,
        subAgentId: subAgent?.id ?? null,
        sourceKind: input.sourceKind,
        category: input.category,
        riskLevel: effectiveRiskLevel,
        kicker,
        title: input.title,
        description: input.description,
        commandPreview: input.commandPreview ?? effectiveRiskPreview?.command ?? null,
        kind,
        actionHint: normalizedActionHint,
        actionKind,
        externalUrl: validatedUrl,
        actionInstructions: input.actionInstructions?.trim() || null,
        riskPreview: effectiveRiskPreview,
        options: effectiveOptions,
        recommendedOptionId: recommended,
        trustFingerprint: input.trustFingerprint ?? null,
        ...(input.approvalBinding ? { approvalBinding: input.approvalBinding } : {}),
      });

      const ev = this.journal.append({
        type: "decision.created",
        projectId: project.id,
        ...(subAgent ? { subAgentId: subAgent.id } : {}),
        payload: {
          card: created,
          projectName: project.name,
          projectColor: project.color,
        },
      });

      // Align decision seq_id with the exact journal event seq_id
      this.sqlite.db
        .query("UPDATE decision_cards SET seq_id = ? WHERE id = ?")
        .run(ev.seqId, created.id);

      // Post decision card message into the active two-tier channel (`sub_agent` or global `anna`, never retired `project`)
      const msg = this.repos.messages.create({
        seqId: ev.seqId,
        channel: subAgent ? "sub_agent" : "anna",
        projectId: project.id,
        subAgentId: subAgent?.id ?? null,
        senderKind: "decision",
        senderName: subAgent ? `SYSTEM · ${subAgent.code}` : `SYSTEM · ${project.name}`,
        subtag: input.category,
        contentMd: renderedContentMd,
        decisionId: created.id,
      });
      this.journal.append({
        type: "chat.message",
        projectId: project.id,
        ...(subAgent ? { subAgentId: subAgent.id } : {}),
        payload: { message: msg },
      });

      if (subAgent) {
        const updatedSa = this.repos.subAgents.update(subAgent.id, { status: "waiting" })!;
        this.journal.append({
          type: "subagent.updated",
          projectId: project.id,
          subAgentId: updatedSa.id,
          payload: { subAgent: updatedSa },
        });
      } else {
        this.repos.projects.update(project.id, { orchestratorStatus: "waiting_decision" });
      }

      return this.repos.decisions.getById(created.id)!;
    });

    return { autoApproved: false, card };
  }

  /**
   * Suspend an async caller (such as MCP `anna_ask_decision` or ACP `request_permission`)
   * until the founder resolves the card from any channel (ANNA / Project / Sub-Agent).
   */
  public async requestDecision(
    input: RequestDecisionInput,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<DecisionResolution> {
    const created = this.createCard(input);
    if (created.autoApproved && created.resolution) {
      return created.resolution;
    }
    const card = created.card!;

    return new Promise<DecisionResolution>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };
      this.waiters.set(card.id, {
        resolve: (res) => {
          cleanup();
          resolve(res);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });
      if (typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          this.waiters.delete(card.id);
          resolve({
            decisionId: card.id,
            chosenOptionId: "timeout_fallback",
            chosenLabel: "timeout_fallback",
            memoryVersion: 0,
          });
        }, options.timeoutMs);
        timer.unref?.();
      }
      if (options?.signal) {
        if (options.signal.aborted) {
          cleanup();
          this.waiters.delete(card.id);
          reject(new Error("Decision wait aborted"));
          return;
        }
        options.signal.addEventListener(
          "abort",
          () => {
            cleanup();
            this.waiters.delete(card.id);
            reject(new Error("Decision wait aborted"));
          },
          { once: true },
        );
      }
    });
  }

  /**
   * Idempotent resolution from any channel (`anna`, `project`, or `sub_agent`).
   * - If already resolved, returns `{ status: 'already_resolved' }` without side effects.
   * - Persists the choice on the decision card itself (+ optional `project_trust_rules`); never writes
   *   the retired `project_memory` table nor bumps `projects.memory_version`.
   * - Resolves in-memory waiter OR triggers `--resume` recovery if annad restarted in between.
   */
  public async resolveDecision(input: {
    decisionId: string;
    optionId: string;
    resolvedFromChannel: "anna" | "project" | "sub_agent";
    skipAnnaWake?: boolean;
    awaitSideEffects?: boolean;
    /** R2-P0-02: Authoritative caller role checked at the service layer (blocks RPC, OOB, and MCP bypasses). */
    callerRole?: string;
  }): Promise<{
    status: "resolved" | "already_resolved";
    card: DecisionCardDTO;
    projectMemoryVersion: number;
  }> {
    const existing = this.repos.decisions.getById(input.decisionId);
    if (!existing) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Decision card not found: ${input.decisionId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }

    // R2-P0-02: Service-layer single choke point — resolving `anna_yaml:*` security confirmation cards
    // is STRICTLY restricted to `local_owner` across RPC, OOB `/approve`, and MCP `anna_resolve_decision`!
    if (existing.trustFingerprint?.startsWith("anna_yaml:") && input.callerRole !== "local_owner") {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "Resolving anna.yaml security confirmation cards is restricted to local_owner",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }

    // C-122: Service-layer single choke point — resolving `team_member_add:*` whitelist approval cards
    // is STRICTLY restricted to human admins (`local_owner` / `remote_admin`) across RPC, OOB, and MCP!
    if (
      existing.trustFingerprint?.startsWith("team_member_add:") &&
      input.callerRole !== "local_owner" &&
      input.callerRole !== "remote_admin"
    ) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "Approving or rejecting project team member additions is restricted to human admins (local_owner / remote_admin)",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }

    const project = this.repos.projects.getById(existing.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${existing.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    if (existing.status !== "pending") {
      return {
        status: "already_resolved",
        card: existing,
        projectMemoryVersion: project.memoryVersion,
      };
    }

    const chosenOption = existing.options.find((o) => o.id === input.optionId);
    if (!chosenOption) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Option '${input.optionId}' not found on decision ${input.decisionId}`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const effectiveChannel: "anna" | "sub_agent" =
      input.resolvedFromChannel === "sub_agent" && existing.subAgentId ? "sub_agent" : "anna";

    let alreadyResolvedRace = false;
    const txResult = this.sqlite.transaction(() => {
      const current = this.repos.decisions.getById(input.decisionId)!;
      if (current.status !== "pending") {
        alreadyResolvedRace = true;
        return {
          card: current,
          projectMemoryVersion: this.repos.projects.getById(current.projectId)!.memoryVersion,
          globalMemoryVersion: this.repos.settings.get().globalMemoryVersion,
        };
      }

      // `project_memory` is retired (database memory belongs to ANNA global only; project decisions
      // live in repo docs). The decision card itself is the durable record → no memory write / bump.
      // The table & `memory_entry_id` column stay untouched for `.prev` rollback compatibility.
      const projMemVer = project.memoryVersion;

      const changed = this.repos.decisions.markResolved({
        decisionId: existing.id,
        chosenOptionId: chosenOption.id,
        resolvedFromChannel: effectiveChannel,
        memoryEntryId: null,
      });

      if (!changed) {
        alreadyResolvedRace = true;
        return {
          card: this.repos.decisions.getById(input.decisionId)!,
          projectMemoryVersion: projMemVer,
          globalMemoryVersion: this.repos.settings.get().globalMemoryVersion,
        };
      }

      if (chosenOption.grantTrustRule && existing.trustFingerprint) {
        this.repos.decisions.upsertTrustRule({
          projectId: existing.projectId,
          trustFingerprint: existing.trustFingerprint,
          description: `Trusted via #${existing.id}: ${existing.title}`,
          sourceDecisionId: existing.id,
        });
      }

      const globalVer = this.repos.settings.get().globalMemoryVersion;
      const updatedCard = this.repos.decisions.getById(existing.id)!;

      const ev = this.journal.append({
        type: "decision.resolved",
        projectId: existing.projectId,
        ...(existing.subAgentId ? { subAgentId: existing.subAgentId } : {}),
        payload: {
          card: updatedCard,
          newProjectMemoryVersion: projMemVer,
          newGlobalMemoryVersion: globalVer,
        },
      });

      const sysMsg = this.repos.messages.create({
        seqId: ev.seqId,
        channel: effectiveChannel,
        projectId: existing.projectId,
        subAgentId: existing.subAgentId,
        senderKind: "system",
        senderName:
          existing.kind === "user_action" ? "SYSTEM · 人工处理已确认" : "SYSTEM · 决策已拍板",
        subtag: project.name,
        tone: "green",
        contentMd:
          existing.kind === "user_action"
            ? `[${project.name}] 人工介入提醒卡 **#${existing.id}** 已确认：**${chosenOption.label}**。`
            : `[${project.name}] 决策卡 **#${existing.id}** 已拍板选定 **${chosenOption.label}**。`,
        decisionId: existing.id,
      });
      this.journal.append({
        type: "chat.message",
        projectId: existing.projectId,
        ...(existing.subAgentId ? { subAgentId: existing.subAgentId } : {}),
        payload: { message: sysMsg },
      });

      if (existing.subAgentId) {
        const sa = this.repos.subAgents.getById(existing.subAgentId);
        if (sa && sa.status === "waiting") {
          const updatedSa = this.repos.subAgents.update(sa.id, { status: "running" })!;
          this.journal.append({
            type: "subagent.updated",
            projectId: sa.projectId,
            subAgentId: sa.id,
            payload: { subAgent: updatedSa },
          });
        }
      } else {
        this.repos.projects.update(existing.projectId, { orchestratorStatus: "idle" });
      }

      return {
        card: updatedCard,
        projectMemoryVersion: projMemVer,
        globalMemoryVersion: globalVer,
      };
    });

    if (alreadyResolvedRace) {
      return {
        status: "already_resolved",
        card: txResult.card,
        projectMemoryVersion: txResult.projectMemoryVersion,
      };
    }

    const resolution: DecisionResolution = {
      decisionId: existing.id,
      chosenOptionId: chosenOption.id,
      chosenLabel: chosenOption.label,
      memoryVersion: txResult.projectMemoryVersion,
    };

    if (this.onDecisionResolvedHook) {
      await this.onDecisionResolvedHook(txResult.card, resolution, {
        awaitSideEffects: Boolean(input.awaitSideEffects),
      });
    }

    const waiter = this.waiters.get(existing.id);
    if (waiter) {
      this.waiters.delete(existing.id);
      waiter.resolve(resolution);
    } else if (this.onResumeAfterRestart) {
      // No live in-memory waiter (e.g. daemon restarted while card was pending) -> trigger --resume / ANNA wake!
      void this.onResumeAfterRestart(txResult.card, resolution, {
        skipAnnaWake: Boolean(input.skipAnnaWake),
      });
    }

    return {
      status: "resolved",
      card: txResult.card,
      projectMemoryVersion: txResult.projectMemoryVersion,
    };
  }

  public cancelAllWaiters(): void {
    for (const [, waiter] of this.waiters) {
      waiter.reject(new Error("Daemon shutting down"));
    }
    this.waiters.clear();
  }
}
