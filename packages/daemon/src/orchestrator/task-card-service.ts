import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  CliDriverId,
  IsolationMode,
  SubAgentDTO,
  TaskCardCommitEntryDTO,
  TaskCardDTO,
  TaskCardItemDTO,
  TaskCardKind,
  TaskCardLivePhase,
  TaskCardStatus,
  TaskChecklistItem,
  ThinkingLevel,
} from "@anna/shared";
import {
  AnnaRpcError,
  canonicalizeChannelId,
  computeCardChannelCoverage,
  inferCardAffectedChannels,
  isCompanionAgentLike,
  isDocsOrTestsOnlyChangedFiles,
  JSON_RPC_ERRORS,
  parseChecklistIdsFromCommitSubject,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { ProjectRecord } from "../db/repos/project.repo.ts";
import type { ReleaseChannelRepo } from "../db/repos/release-channel.repo.ts";
import { removeDirectBackup } from "../worktree/direct-backup.ts";
import { matchWithBunGlob } from "./release-manifest.ts";
import {
  resolveEffectiveProjectReleaseProfiles,
  resolveProjectFormalChannels,
} from "./release-service.ts";

export { isDocsOrTestsOnlyChangedFiles };

const SEALED_CARD_STATUSES = new Set<TaskCardStatus>([
  "merged_unreleased",
  "releasing",
  "released",
  "archived",
  "discarded",
]);

function isRecoveringFromFailureOrBlocked(card: Pick<TaskCardDTO, "status" | "livePhase">): boolean {
  return card.status === "failed" || card.status === "blocked" || card.livePhase === "blocked";
}

/**
 * Resolves the effective release channels for a project.
 * - Explicit `project.releaseChannels` always wins.
 * - Single-channel projects return `[]` (UI hides channel pills).
 * - Multi-app repos containing both `apps/desktop` and `apps/mobile-demo` (or `apps/mobile`)
 *   auto-infer `["desktop", "mobile"]` (e.g. PROJECT ANNA).
 */
export function resolveProjectReleaseChannels(
  project: Pick<ProjectRecord, "rootPath" | "botKind" | "releaseChannels">,
): string[] {
  if (project.botKind !== "dev") return [];
  if (project.releaseChannels && project.releaseChannels.length > 0) {
    return Array.from(new Set(project.releaseChannels.map((c) => c.trim().toLowerCase()).filter(Boolean)));
  }
  if (project.rootPath) {
    const hasDesktop = existsSync(join(project.rootPath, "apps", "desktop"));
    const hasMobile =
      existsSync(join(project.rootPath, "apps", "mobile-demo")) ||
      existsSync(join(project.rootPath, "apps", "mobile"));
    if (hasDesktop && hasMobile) {
      return ["desktop", "mobile"];
    }
  }
  return [];
}

/**
 * Infers which release channels are affected by `changedFiles` on a project (Release V2.5 unified).
 * - When declared/configured/organic release channels exist, evaluates `paths` + `excludePaths` via `Bun.Glob`.
 * - Falls back to legacy `project.releaseChannels` (`apps/desktop` + `apps/mobile-demo`) when unconfigured.
 */
export function inferAffectedChannelsDetailed(
  project: Pick<ProjectRecord, "id" | "rootPath" | "botKind" | "releaseChannels" | "releaseProfiles"> | Pick<ProjectRecord, "rootPath" | "botKind" | "releaseChannels">,
  changedFiles: string[],
  channelRepo?: ReleaseChannelRepo | null,
): { autoExempt: boolean; affectedChannels: string[] } {
  if (project.botKind !== "dev") return { autoExempt: true, affectedChannels: [] };
  if (isDocsOrTestsOnlyChangedFiles(changedFiles)) {
    return { autoExempt: true, affectedChannels: [] };
  }

  // Prefer unified V2.5 ReleaseChannel configs (`.anna/releases.json` + settings + organic channels)
  if ("releaseProfiles" in project) {
    const effective = resolveEffectiveProjectReleaseProfiles(project, channelRepo);
    const formal = effective.filter((c) => c.settlesCards !== false && c.kind !== "preview");
    if (formal.length > 0) {
      return inferCardAffectedChannels(formal, changedFiles, matchWithBunGlob);
    }
  }

  // Legacy fallback for projects using `project.releaseChannels` without `.anna/releases.json`
  const configured = resolveProjectReleaseChannels(project);
  if (configured.length === 0) return { autoExempt: false, affectedChannels: [] };
  const hit = new Set<string>();
  const normalized = changedFiles.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, ""));
  for (const file of normalized) {
    if (
      configured.includes("desktop") &&
      (file.startsWith("apps/desktop/") ||
        file.startsWith("packages/daemon/") ||
        file.startsWith("packages/shared/") ||
        file.startsWith("scripts/"))
    ) {
      hit.add("desktop");
    }
    if (
      configured.includes("mobile") &&
      (file.startsWith("apps/mobile-demo/") ||
        file.startsWith("apps/mobile/") ||
        file.startsWith("packages/shared/"))
    ) {
      hit.add("mobile");
    }
    for (const ch of configured) {
      if (ch !== "desktop" && ch !== "mobile") {
        if (file.startsWith(`apps/${ch}/`) || file.startsWith(`${ch}/`)) {
          hit.add(ch);
        }
      }
    }
  }
  return { autoExempt: false, affectedChannels: configured.filter((ch) => hit.has(ch)) };
}

/**
 * Infers which release channels are affected by `changedFiles` on a multi-channel project.
 * Returns `[]` for single-channel legacy projects without declared profiles.
 */
export function inferAffectedChannels(
  project: Pick<ProjectRecord, "id" | "rootPath" | "botKind" | "releaseChannels" | "releaseProfiles"> | Pick<ProjectRecord, "rootPath" | "botKind" | "releaseChannels">,
  changedFiles: string[],
  channelRepo?: ReleaseChannelRepo | null,
): string[] {
  return inferAffectedChannelsDetailed(project, changedFiles, channelRepo).affectedChannels;
}

export function checklistToCardItems(checklist: TaskChecklistItem[]): TaskCardItemDTO[] {
  return checklist
    .filter((it) => !it.archived)
    .map((it) => ({
      id: it.id,
      title: it.title,
      ...(typeof it.summary === "string" && it.summary.trim() ? { summary: it.summary.trim() } : {}),
      checked: it.status === "done" || it.status === "review",
      updatedAt: it.updatedAt ?? Date.now(),
      ...(it.commitSha ? { commitSha: it.commitSha } : {}),
    }));
}

export type TodoChecklistSeed = string | { id?: string; title: string; summary?: string };

export function normalizeTodoChecklistItems(
  checklist?: readonly TodoChecklistSeed[] | null,
): TaskCardItemDTO[] {
  if (!Array.isArray(checklist) || checklist.length === 0) return [];
  const now = Date.now();
  const out: TaskCardItemDTO[] = [];
  const usedIds = new Set<string>();
  let seq = 1;
  for (const raw of checklist) {
    const title = (typeof raw === "string" ? raw : raw?.title ?? "").trim().slice(0, 200);
    if (!title) continue;
    const summary =
      typeof raw === "object" && raw !== null && typeof raw.summary === "string"
        ? raw.summary.trim().slice(0, 200)
        : "";
    let id =
      typeof raw === "object" && raw !== null && typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : "";
    if (!id || usedIds.has(id)) {
      while (usedIds.has(`chk_${seq}`)) seq += 1;
      id = `chk_${seq}`;
      seq += 1;
    }
    usedIds.add(id);
    out.push({
      id,
      title,
      ...(summary ? { summary } : {}),
      checked: false,
      updatedAt: now,
    });
    if (out.length >= 30) break;
  }
  return out;
}

/**
 * Matches final post-rebase Git commits (`sha` + `subject`) against checklist items via
 * `[C-xxx/chk_N]` / `[chk_N]` markers and backfills each matching item's real `commitSha`.
 */
export function backfillChecklistCommitShas(
  items: readonly TaskCardItemDTO[],
  commitEntries: readonly TaskCardCommitEntryDTO[] | undefined,
): TaskCardItemDTO[] {
  if (!commitEntries || commitEntries.length === 0 || items.length === 0) {
    return items.map((it) => ({ ...it }));
  }
  const shaByItemId = new Map<string, string>();
  // Iterate chronologically oldest->newest (git log returns newest first) so latest tagged commit wins
  for (let i = commitEntries.length - 1; i >= 0; i -= 1) {
    const entry = commitEntries[i]!;
    if (!entry.sha || !entry.subject) continue;
    const ids = parseChecklistIdsFromCommitSubject(entry.subject);
    for (const id of ids) {
      shaByItemId.set(id.toLowerCase(), entry.sha);
    }
  }
  if (shaByItemId.size === 0) {
    return items.map((it) => ({ ...it }));
  }
  return items.map((it) => {
    const matched = shaByItemId.get(it.id.toLowerCase());
    return matched ? { ...it, commitSha: matched } : { ...it };
  });
}

function inferCardKind(project: ProjectRecord, subAgent: SubAgentDTO): TaskCardKind {
  if (project.botKind !== "dev") return project.botKind === "ops" ? "ops" : "non_code";
  if (subAgent.isolationMode === "direct") return "research";
  return "code";
}

function deriveRoundTitle(
  checklist: TaskChecklistItem[],
  fallbackTitle: string,
): string {
  const active = checklist.filter((it) => !it.archived);
  if (active.length === 1 && active[0]?.title?.trim()) {
    return active[0].title.trim().slice(0, 120);
  }
  const t = fallbackTitle.trim();
  if (t) return t.slice(0, 120);
  if (active[0]?.title?.trim()) return active[0].title.trim().slice(0, 120);
  return "任务轮次";
}

function summarizeChecklistFeedback(checklist: TaskChecklistItem[]): string | null {
  const feedbacks = checklist
    .filter((it) => !it.archived && typeof it.feedback === "string" && it.feedback.trim().length > 0)
    .map((it) => `- ${it.title}：${it.feedback!.trim()}`);
  if (feedbacks.length === 0) return null;
  return feedbacks.join("\n").slice(0, 4000);
}

/**
 * Condenses a raw ANNA instruction (often multi-paragraph Markdown) into a single plain line for the
 * card's `liveSummary`: drops code fences / headings / list & quote markers / emphasis, takes the first
 * meaningful line, collapses whitespace and caps the length.
 */
export function refineInstructionSummary(raw: string, maxLen = 120): string {
  if (!raw) return "";
  const withoutFences = raw.replace(/```[\s\S]*?```/g, " ");
  let headingFallback = "";
  for (const line of withoutFences.split(/\r?\n/)) {
    const isHeading = /^\s*#{1,6}\s+/.test(line);
    const cleaned = line
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, "")
      .replace(/<\/?[a-zA-Z_][\w-]*[^>]*>/g, " ")
      .replace(/\*\*|__|`/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned || /^[-=*_|:\s]+$/.test(cleaned)) continue;
    // Headings are usually generic labels ("## 追问", "## 任务"); prefer the first body line.
    if (isHeading) {
      headingFallback ||= cleaned;
      continue;
    }
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
  }
  return headingFallback.length > maxLen ? `${headingFallback.slice(0, maxLen - 1)}…` : headingFallback;
}

function resolveWorktreeHeadBaseline(
  subAgent: Pick<SubAgentDTO, "isolationMode" | "worktreePath" | "headCommit" | "baseCommit">,
  explicitCardBaseCommit?: string | null,
): string | null {
  const explicit = explicitCardBaseCommit?.trim();
  if (explicit) return explicit;
  if ((subAgent.isolationMode ?? "worktree") === "worktree" && subAgent.worktreePath && existsSync(subAgent.worktreePath)) {
    try {
      const res = Bun.spawnSync(["git", "--no-optional-locks", "rev-parse", "HEAD"], {
        cwd: subAgent.worktreePath,
        stdout: "pipe",
        stderr: "ignore",
        windowsHide: true,
      });
      if (res.exitCode === 0) {
        const sha = res.stdout.toString("utf8").trim();
        if (sha) return sha;
      }
    } catch {
      // fall through to persisted commits
    }
  }
  return subAgent.headCommit ?? subAgent.baseCommit ?? null;
}

/**
 * Transparent dual-write service maintaining the Briefing V2 `task_cards` ledger.
 *
 * Design invariants:
 * - 1 card (`C-xxx`) = 1 delivery round (`steer` / `rework` reuse the same card; only after sealing
 *   into `merged_unreleased` / `released` / `archived` / `discarded` does the next round allocate `C-xxx+1`).
 * - Completely decoupled from hot-reused `sub_agents` slots, permanently fixing the archive black hole.
 * - Worker MCP tool signatures remain 100% unchanged and backward-compatible.
 */
export class TaskCardService {
  private readonly repos: Repositories;
  private readonly journal: EventJournal;
  private onProjectUpdated?: (project: ProjectRecord) => void;

  constructor(deps: {
    repos: Repositories;
    journal: EventJournal;
    onProjectUpdated?: (project: ProjectRecord) => void;
  }) {
    this.repos = deps.repos;
    this.journal = deps.journal;
    this.onProjectUpdated = deps.onProjectUpdated;
  }

  public setOnProjectUpdated(fn: (project: ProjectRecord) => void): void {
    this.onProjectUpdated = fn;
  }

  private mergeSlotMetadata(card: TaskCardDTO, sa: SubAgentDTO): TaskCardDTO {
    if (SEALED_CARD_STATUSES.has(card.status)) {
      return {
        ...card,
        branch: card.branch ?? sa.branch,
        isolationMode: card.isolationMode ?? sa.isolationMode,
        cliDriver: card.cliDriver ?? sa.cliDriver,
        modelId: card.modelId !== undefined ? card.modelId : (sa.modelId ?? null),
        thinking: card.thinking !== undefined ? card.thinking : (sa.thinking ?? null),
        allowedPaths: card.allowedPaths ?? sa.allowedPaths,
      };
    }
    return {
      ...card,
      branch: sa.branch,
      isolationMode: sa.isolationMode,
      cliDriver: sa.cliDriver,
      modelId: sa.modelId ?? null,
      thinking: sa.thinking ?? null,
      allowedPaths: sa.allowedPaths,
    };
  }

  public enrichCard(card: TaskCardDTO): TaskCardDTO {
    if (!card.subAgentId) {
      if (card.status === "todo") {
        return {
          ...card,
          ...(card.plannedIsolationMode && !card.isolationMode
            ? { isolationMode: card.plannedIsolationMode }
            : {}),
          ...(card.plannedAllowedPaths?.length && !card.allowedPaths?.length
            ? { allowedPaths: card.plannedAllowedPaths }
            : {}),
        };
      }
      return card;
    }
    const sa = this.repos.subAgents.getById(card.subAgentId);
    if (!sa) return card;
    return this.mergeSlotMetadata(card, sa);
  }

  private enrichCardList(cards: TaskCardDTO[]): TaskCardDTO[] {
    const saCache = new Map<string, SubAgentDTO | null>();
    return cards.map((card) => {
      if (!card.subAgentId) {
        return this.enrichCard(card);
      }
      let sa = saCache.get(card.subAgentId);
      if (sa === undefined) {
        sa = this.repos.subAgents.getById(card.subAgentId);
        saCache.set(card.subAgentId, sa);
      }
      if (!sa) return card;
      return this.mergeSlotMetadata(card, sa);
    });
  }

  public listCards(filter?: {
    projectId?: string;
    statuses?: TaskCardStatus[];
    limit?: number;
  }): TaskCardDTO[] {
    return this.enrichCardList(this.repos.taskCards.list(filter));
  }

  /** Bounded snapshot listing for `system.hello` (all active/unreleased + newest N historical). */
  public listCardsForSnapshot(historicalLimit = 30): TaskCardDTO[] {
    return this.enrichCardList(this.repos.taskCards.listForSnapshot(historicalLimit));
  }

  public getCard(cardId: string): TaskCardDTO {
    const card = this.repos.taskCards.getById(cardId);
    if (!card) {
      throw new AnnaRpcError("NOT_FOUND", `TaskCard ${cardId} not found`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    return this.enrichCard(card);
  }

  public findActiveCardIdBySubAgent(subAgentId: string): string | null {
    return this.repos.taskCards.findActiveBySubAgent(subAgentId)?.id ?? null;
  }

  /**
   * Creates a queued Todo-state `C-xxx` round card WITHOUT spawning an Agent, worktree, or CLI process.
   * Users or ANNA can stack multiple Todo cards and launch them later individually or in batch ("一键开工").
   */
  public createTodoCard(input: {
    projectId: string;
    title: string;
    goalSummary?: string | null;
    specMd?: string | null;
    kind?: TaskCardKind;
    checklist?: readonly TodoChecklistSeed[];
    roleId?: string | null;
    workerCode?: string | null;
    isolationMode?: IsolationMode | null;
    cliDriver?: CliDriverId | null;
    modelId?: string | null;
    thinking?: ThinkingLevel | null;
    allowedPaths?: string[];
  }): TaskCardDTO {
    const project = this.repos.projects.getById(input.projectId);
    if (!project) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Project not found: ${input.projectId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    if (project.status === "archived") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Cannot create Todo card on archived project ${project.name}`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const cleanTitle = input.title.trim().slice(0, 120);
    if (!cleanTitle) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Todo card title cannot be empty",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const cleanGoal =
      typeof input.goalSummary === "string" && input.goalSummary.trim()
        ? input.goalSummary.trim().slice(0, 400)
        : null;
    const cleanSpec =
      typeof input.specMd === "string" && input.specMd.trim()
        ? input.specMd.trim().slice(0, 40_000)
        : null;
    const plannedIsolationMode = input.isolationMode ?? null;
    const inferredKind: TaskCardKind =
      input.kind ??
      (project.botKind !== "dev"
        ? project.botKind === "ops"
          ? "ops"
          : "non_code"
        : plannedIsolationMode === "direct"
          ? "research"
          : "code");
    const items = normalizeTodoChecklistItems(input.checklist);
    const cleanAllowedPaths = (input.allowedPaths ?? [])
      .map((p) => p.trim())
      .filter(Boolean)
      .slice(0, 32);

    const { seq, code } = this.repos.projects.allocateCardSeq(project.id);
    const card = this.repos.taskCards.create({
      projectId: project.id,
      seq,
      code,
      subAgentId: null,
      workerCode: "",
      kind: inferredKind,
      title: cleanTitle,
      goalSummary: cleanGoal,
      specMd: cleanSpec,
      items,
      status: "todo",
      plannedRoleId: input.roleId?.trim() || null,
      plannedWorkerCode: input.workerCode?.trim() || null,
      plannedIsolationMode,
      plannedAllowedPaths: cleanAllowedPaths.length > 0 ? cleanAllowedPaths : null,
      cliDriver: input.cliDriver ?? null,
      modelId: input.modelId?.trim() || null,
      thinking: input.thinking ?? null,
    });
    const enriched = this.enrichCard(card);
    this.journal.append({
      type: "taskCard.created",
      projectId: project.id,
      payload: { card: enriched },
    });
    return enriched;
  }

  /** Updates an unstarted `todo` C-card in place (rejects non-todo cards). */
  public updateTodoCard(input: {
    cardId: string;
    title?: string;
    goalSummary?: string | null;
    specMd?: string | null;
    kind?: TaskCardKind;
    checklist?: readonly TodoChecklistSeed[];
    roleId?: string | null;
    workerCode?: string | null;
    isolationMode?: IsolationMode | null;
    cliDriver?: CliDriverId | null;
    modelId?: string | null;
    thinking?: ThinkingLevel | null;
    allowedPaths?: string[] | null;
  }): TaskCardDTO {
    const cur = this.repos.taskCards.getById(input.cardId);
    if (!cur) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `TaskCard ${input.cardId} not found`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    if (cur.status !== "todo") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `TaskCard ${cur.code} is in status "${cur.status}" and can no longer be edited as a Todo card`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const nextTitle =
      input.title !== undefined ? input.title.trim().slice(0, 120) : undefined;
    if (nextTitle !== undefined && !nextTitle) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Todo card title cannot be empty",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const cleanAllowedPaths =
      input.allowedPaths === undefined
        ? undefined
        : input.allowedPaths === null
          ? null
          : input.allowedPaths.map((p) => p.trim()).filter(Boolean).slice(0, 32);

    const updated = this.repos.taskCards.update(cur.id, {
      ...(nextTitle !== undefined ? { title: nextTitle } : {}),
      ...(input.goalSummary !== undefined
        ? {
            goalSummary:
              typeof input.goalSummary === "string" && input.goalSummary.trim()
                ? input.goalSummary.trim().slice(0, 400)
                : null,
          }
        : {}),
      ...(input.specMd !== undefined
        ? {
            specMd:
              typeof input.specMd === "string" && input.specMd.trim()
                ? input.specMd.trim().slice(0, 40_000)
                : null,
          }
        : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.checklist !== undefined
        ? { items: normalizeTodoChecklistItems(input.checklist) }
        : {}),
      ...(input.roleId !== undefined
        ? { plannedRoleId: input.roleId ? input.roleId.trim() || null : null }
        : {}),
      ...(input.workerCode !== undefined
        ? { plannedWorkerCode: input.workerCode ? input.workerCode.trim() || null : null }
        : {}),
      ...(input.isolationMode !== undefined
        ? { plannedIsolationMode: input.isolationMode ?? null }
        : {}),
      ...(cleanAllowedPaths !== undefined ? { plannedAllowedPaths: cleanAllowedPaths } : {}),
      ...(input.cliDriver !== undefined ? { cliDriver: input.cliDriver ?? null } : {}),
      ...(input.modelId !== undefined
        ? { modelId: input.modelId ? input.modelId.trim() || null : null }
        : {}),
      ...(input.thinking !== undefined ? { thinking: input.thinking ?? null } : {}),
    })!;
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: cur.projectId,
      payload: { card: enriched },
    });
    return enriched;
  }

  /** Discards an unstarted `todo` C-card (`todo` → `discarded`). */
  public discardTodoCard(cardId: string, reason?: string): TaskCardDTO {
    const cur = this.repos.taskCards.getById(cardId);
    if (!cur) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `TaskCard ${cardId} not found`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    if (cur.status !== "todo") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `TaskCard ${cur.code} is in status "${cur.status}", not "todo"`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const now = Date.now();
    const note = reason?.trim() ? `[已取消待办] ${reason.trim()}` : null;
    const updated = this.repos.taskCards.update(cur.id, {
      status: "discarded",
      archivedAt: now,
      livePhase: null,
      liveSummary: null,
      ...(note ? { feedbackMd: this.appendCardNote(cur.feedbackMd, note) } : {}),
    })!;
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: cur.projectId,
      payload: { card: enriched },
    });
    return enriched;
  }

  /** Called from `LifecycleService.spawnSubAgent`. Standby workers without initial tasks, release-bound agents, or standing direct-chat companions skip creating an active `C-xxx` card. When `existingTaskCardId` references a `todo` card, promotes that exact `C-xxx` card in place instead of allocating `C-xxx+1`. */
  public onWorkerSpawned(input: {
    project: ProjectRecord;
    subAgent: SubAgentDTO;
    standby?: boolean;
    cardBaseCommit?: string | null;
    existingTaskCardId?: string | null;
  }): TaskCardDTO | null {
    const { project, subAgent, standby } = input;
    if (subAgent.activeReleaseId || isCompanionAgentLike(subAgent)) return null;
    const items = checklistToCardItems(subAgent.checklist ?? []);
    if (standby && items.length === 0 && !input.existingTaskCardId) return null;

    const cardBaseCommit = resolveWorktreeHeadBaseline(subAgent, input.cardBaseCommit);

    if (input.existingTaskCardId) {
      const existing = this.repos.taskCards.getById(input.existingTaskCardId);
      if (existing && existing.projectId === project.id && existing.status === "todo") {
        const promoted = this.repos.taskCards.update(existing.id, {
          subAgentId: subAgent.id,
          workerCode: subAgent.code,
          kind: inferCardKind(project, subAgent),
          status: "running",
          livePhase: null,
          liveSummary: null,
          items: items.length > 0 ? items : existing.items,
          cliDriver: subAgent.cliDriver,
          modelId: subAgent.modelId ?? null,
          thinking: subAgent.thinking ?? null,
          branch: subAgent.branch,
          baseCommit: subAgent.baseCommit,
          headCommit: cardBaseCommit ?? subAgent.headCommit,
          cardBaseCommit,
          cardDiffAdd: cardBaseCommit ? 0 : null,
          cardDiffDel: cardBaseCommit ? 0 : null,
        })!;
        const enrichedPromoted = this.enrichCard(promoted);
        this.journal.append({
          type: "taskCard.updated",
          projectId: project.id,
          subAgentId: subAgent.id,
          payload: { card: enrichedPromoted },
        });
        return enrichedPromoted;
      }
    }

    let fromCardId: string | null = null;
    for (const refId of subAgent.handoffFromIds ?? []) {
      const prev = this.repos.taskCards.findLatestBySubAgent(refId);
      if (prev) {
        fromCardId = prev.id;
        break;
      }
    }

    const { seq, code } = this.repos.projects.allocateCardSeq(project.id);
    const card = this.repos.taskCards.create({
      projectId: project.id,
      seq,
      code,
      subAgentId: subAgent.id,
      workerCode: subAgent.code,
      fromCardId,
      kind: inferCardKind(project, subAgent),
      title: deriveRoundTitle(subAgent.checklist ?? [], subAgent.taskTitle),
      goalSummary: subAgent.taskSummary ?? null,
      items,
      status: "running",
      cliDriver: subAgent.cliDriver,
      modelId: subAgent.modelId ?? null,
      thinking: subAgent.thinking ?? null,
      branch: subAgent.branch,
      baseCommit: subAgent.baseCommit,
      headCommit: cardBaseCommit ?? subAgent.headCommit,
      cardBaseCommit,
      cardDiffAdd: cardBaseCommit ? 0 : null,
      cardDiffDel: cardBaseCommit ? 0 : null,
      ...(subAgent.joinGroupId
        ? {
            joinGroupId: subAgent.joinGroupId,
            joinExpectedCount: subAgent.joinExpectedCount ?? 1,
            joinPolicy: subAgent.joinPolicy ?? "all_settled",
          }
        : {}),
    });
    const enriched = this.enrichCard(card);
    this.journal.append({
      type: "taskCard.created",
      projectId: project.id,
      subAgentId: subAgent.id,
      payload: { card: enriched },
    });
    return enriched;
  }

  private appendCardNote(existing: string | null | undefined, note: string): string {
    const trimmed = (existing ?? "").trim();
    if (!trimmed) return note;
    if (trimmed.includes(note)) return trimmed;
    return `${trimmed}\n\n${note}`;
  }

  private hasUnmergedReviewChanges(card: TaskCardDTO, subAgent?: SubAgentDTO | null): boolean {
    if (card.status !== "review") return false;
    if (card.mergedCommit || card.mergedAt != null) return false;
    if (card.diffAdd + card.diffDel > 0 || card.changedFiles.length > 0) return true;
    if (subAgent && !subAgent.merged && subAgent.diffAdd + subAgent.diffDel > 0) return true;
    return false;
  }

  /**
   * Archives stale zombie cards (`failed` / `waiting` / `blocked` / `running`, and 0-diff `review`)
   * owned by the same Worker slot when superseded by a newer round card, while strictly protecting
   * any `review` card that still has unmerged changes awaiting preview.
   */
  private archiveSlotZombies(input: {
    projectId: string;
    subAgent: SubAgentDTO;
    keepCardId: string;
    supersededByCode: string;
    includeRunningOrBlocked?: boolean;
  }): number {
    const now = Date.now();
    const note = `superseded by ${input.supersededByCode}`;
    const others = this.repos.taskCards
      .listActiveBySubAgent(input.subAgent.id)
      .filter((c) => c.id !== input.keepCardId);
    let archivedCount = 0;
    for (const old of others) {
      if (this.hasUnmergedReviewChanges(old, input.subAgent)) {
        // Protect unmerged review cards awaiting human/orchestrator preview.
        continue;
      }
      const isZombieStatus =
        old.status === "failed" ||
        old.status === "waiting" ||
        old.status === "blocked" ||
        (input.includeRunningOrBlocked && (old.status === "running" || old.status === "review"));
      if (!isZombieStatus) continue;
      const sealed = this.repos.taskCards.update(old.id, {
        status: "archived",
        archivedAt: now,
        livePhase: null,
        liveSummary: null,
        feedbackMd: this.appendCardNote(old.feedbackMd, note),
      });
      if (sealed) {
        archivedCount += 1;
        this.journal.append({
          type: "taskCard.updated",
          projectId: input.projectId,
          subAgentId: input.subAgent.id,
          payload: { card: this.enrichCard(sealed) },
        });
      }
    }
    return archivedCount;
  }

  /**
   * Walks the `fromCardId` relay chain of a merged/archived successor card and archives any
   * lingering `failed` / `blocked` ancestor cards so relay chains never leave zombie alerts behind.
   */
  public archiveSupersededAncestors(card: TaskCardDTO): number {
    const now = Date.now();
    const note = `superseded by ${card.code}`;
    const visited = new Set<string>([card.id]);
    let cursorId = card.fromCardId ?? null;
    let archivedCount = 0;
    let depth = 0;
    while (cursorId && !visited.has(cursorId) && depth < 20) {
      visited.add(cursorId);
      depth += 1;
      const ancestor = this.repos.taskCards.getById(cursorId);
      if (!ancestor) break;
      if (ancestor.status === "failed" || ancestor.status === "blocked") {
        const updated = this.repos.taskCards.update(ancestor.id, {
          status: "archived",
          archivedAt: now,
          livePhase: null,
          liveSummary: null,
          feedbackMd: this.appendCardNote(ancestor.feedbackMd, note),
        });
        if (updated) {
          archivedCount += 1;
          this.journal.append({
            type: "taskCard.updated",
            projectId: updated.projectId,
            ...(updated.subAgentId ? { subAgentId: updated.subAgentId } : {}),
            payload: { card: this.enrichCard(updated) },
          });
        }
      }
      cursorId = ancestor.fromCardId ?? null;
    }
    return archivedCount;
  }

  /**
   * Called from `CommandBus.sendToSubAgent`:
   * - If an active unsealed card (`running | blocked | waiting | review | failed`) exists for this Worker
   *   AND `!freshSession && !newRound` (steer / rework / retry / in-round follow-up), reuse the SAME `C-xxx` card
   *   and move it back to `running`, while cleaning up any older `failed`/`waiting`/`blocked` zombies on that slot.
   * - If the previous card was already sealed (`merged_unreleased | releasing | released | archived | discarded`),
   *   or `freshSession === true`, or `newRound === true`, or none exists yet: allocate a brand-new `C-xxx+1`
   *   linked via `fromCardId` and auto-archive lingering `failed`/`waiting` zombies on that slot (`superseded by C-xxx+1`)
   *   while protecting any unmerged `review` preview card.
   */
  public onWorkerDispatched(input: {
    project: ProjectRecord;
    subAgent: SubAgentDTO;
    titleHint?: string;
    goalSummary?: string | null;
    freshSession?: boolean;
    newRound?: boolean;
    cardBaseCommit?: string | null;
    existingTaskCardId?: string | null;
  }): TaskCardDTO {
    const { project, subAgent, titleHint, goalSummary, freshSession, newRound } = input;
    const items = checklistToCardItems(subAgent.checklist ?? []);
    const active = this.repos.taskCards.findActiveBySubAgent(subAgent.id);

    if (input.existingTaskCardId) {
      const existing = this.repos.taskCards.getById(input.existingTaskCardId);
      if (existing && existing.projectId === project.id && existing.status === "todo") {
        const prevCard = active ?? this.repos.taskCards.findLatestBySubAgent(subAgent.id);
        const linkedFromCardId = freshSession ? null : prevCard ? prevCard.id : null;
        const cardBaseCommit = resolveWorktreeHeadBaseline(subAgent, input.cardBaseCommit);
        const promoted = this.repos.taskCards.update(existing.id, {
          subAgentId: subAgent.id,
          workerCode: subAgent.code,
          fromCardId: linkedFromCardId,
          kind: inferCardKind(project, subAgent),
          status: "running",
          livePhase: null,
          liveSummary: null,
          items: items.length > 0 ? items : existing.items,
          goalSummary:
            goalSummary !== undefined
              ? goalSummary
              : (existing.goalSummary ?? subAgent.taskSummary ?? null),
          cliDriver: subAgent.cliDriver,
          modelId: subAgent.modelId ?? null,
          thinking: subAgent.thinking ?? null,
          branch: subAgent.branch,
          baseCommit: subAgent.baseCommit,
          headCommit: cardBaseCommit ?? subAgent.headCommit,
          cardBaseCommit,
          cardDiffAdd: cardBaseCommit ? 0 : null,
          cardDiffDel: cardBaseCommit ? 0 : null,
        })!;
        this.archiveSlotZombies({
          projectId: project.id,
          subAgent,
          keepCardId: promoted.id,
          supersededByCode: promoted.code,
          includeRunningOrBlocked: Boolean(freshSession || newRound),
        });
        const enrichedPromoted = this.enrichCard(promoted);
        this.journal.append({
          type: "taskCard.updated",
          projectId: project.id,
          subAgentId: subAgent.id,
          payload: { card: enrichedPromoted },
        });
        return enrichedPromoted;
      }
    }

    if (active && !freshSession && !newRound) {
      const clearRecoveryFeedback = isRecoveringFromFailureOrBlocked(active);
      const updated = this.repos.taskCards.update(active.id, {
        status: "running",
        livePhase: null,
        liveSummary: null,
        ...(clearRecoveryFeedback ? { feedbackMd: null } : {}),
        workerCode: subAgent.code,
        items: items.length > 0 ? items : active.items,
        goalSummary: goalSummary !== undefined ? goalSummary : (subAgent.taskSummary ?? active.goalSummary),
        cliDriver: subAgent.cliDriver,
        modelId: subAgent.modelId ?? null,
        thinking: subAgent.thinking ?? null,
        branch: subAgent.branch,
        baseCommit: active.baseCommit ?? subAgent.baseCommit,
        headCommit: subAgent.headCommit ?? active.headCommit,
      })!;
      const enriched = this.enrichCard(updated);
      this.journal.append({
        type: "taskCard.updated",
        projectId: project.id,
        subAgentId: subAgent.id,
        payload: { card: enriched },
      });
      this.archiveSlotZombies({
        projectId: project.id,
        subAgent,
        keepCardId: updated.id,
        supersededByCode: updated.code,
      });
      return enriched;
    }

    const prevCard = active ?? this.repos.taskCards.findLatestBySubAgent(subAgent.id);
    // Only link `fromCardId` when preserving context across rounds (`freshSession !== true`).
    // Starting an unrelated task with `freshSession: true` clears CLI context and must not
    // display a spurious `← C-xxx` lineage link on the new round card.
    const linkedFromCardId = freshSession ? null : prevCard ? prevCard.id : null;
    const cardBaseCommit = resolveWorktreeHeadBaseline(subAgent, input.cardBaseCommit);
    const { seq, code } = this.repos.projects.allocateCardSeq(project.id);
    const card = this.repos.taskCards.create({
      projectId: project.id,
      seq,
      code,
      subAgentId: subAgent.id,
      workerCode: subAgent.code,
      fromCardId: linkedFromCardId,
      kind: inferCardKind(project, subAgent),
      title: deriveRoundTitle(subAgent.checklist ?? [], titleHint ?? subAgent.taskTitle),
      goalSummary: goalSummary !== undefined ? goalSummary : (subAgent.taskSummary ?? null),
      items,
      status: "running",
      cliDriver: subAgent.cliDriver,
      modelId: subAgent.modelId ?? null,
      thinking: subAgent.thinking ?? null,
      branch: subAgent.branch,
      baseCommit: subAgent.baseCommit,
      headCommit: cardBaseCommit ?? subAgent.headCommit,
      cardBaseCommit,
      cardDiffAdd: cardBaseCommit ? 0 : null,
      cardDiffDel: cardBaseCommit ? 0 : null,
      ...(subAgent.joinGroupId
        ? {
            joinGroupId: subAgent.joinGroupId,
            joinExpectedCount: subAgent.joinExpectedCount ?? 1,
            joinPolicy: subAgent.joinPolicy ?? "all_settled",
          }
        : {}),
    });
    // Auto-archive stale `failed` / `waiting` / `blocked` / `running` zombie cards on this slot
    // with `superseded by C-xxx+1`, while protecting unmerged `review` cards awaiting preview.
    this.archiveSlotZombies({
      projectId: project.id,
      subAgent,
      keepCardId: card.id,
      supersededByCode: card.code,
      includeRunningOrBlocked: Boolean(freshSession || newRound),
    });
    const enriched = this.enrichCard(card);
    this.journal.append({
      type: "taskCard.created",
      projectId: project.id,
      subAgentId: subAgent.id,
      payload: { card: enriched },
    });
    return enriched;
  }

  /** Mirrors checklist progress onto the active `C-xxx` card. Auto-archives non-code / 0-diff cards when all items are `done`. */
  public onChecklistUpdated(input: {
    project: ProjectRecord;
    subAgent: SubAgentDTO;
    callerIsOrchestrator?: boolean;
  }): TaskCardDTO | null {
    const { project, subAgent, callerIsOrchestrator } = input;
    if (subAgent.activeReleaseId) return null;
    const activeChecklist = (subAgent.checklist ?? []).filter((it) => !it.archived);
    let card = this.repos.taskCards.findActiveBySubAgent(subAgent.id);
    if (!card) {
      if (activeChecklist.length === 0) return null;
      card = this.onWorkerDispatched({ project, subAgent });
      if (!card) return null;
    }
    const items = checklistToCardItems(subAgent.checklist ?? []);
    const allDone = activeChecklist.length > 0 && activeChecklist.every((it) => it.status === "done");
    const derivedFeedback = summarizeChecklistFeedback(subAgent.checklist ?? []);
    const hasPendingDiff = (subAgent.diffAdd ?? 0) + (subAgent.diffDel ?? 0) > 0;
    const isDirectOrZeroDiff =
      card.kind !== "code" || subAgent.isolationMode === "direct" || !hasPendingDiff;
    const shouldAutoArchive = Boolean(callerIsOrchestrator) && allDone && isDirectOrZeroDiff;

    const updated = this.repos.taskCards.update(card.id, {
      items,
      ...(derivedFeedback && !card.feedbackMd ? { feedbackMd: derivedFeedback } : {}),
      ...(shouldAutoArchive
        ? { status: "archived", archivedAt: Date.now(), livePhase: null, liveSummary: null }
        : {}),
    });
    if (shouldAutoArchive && subAgent.isolationMode === "direct") {
      const backupDir = this.repos.subAgents.getDirectBackupPath(subAgent.id);
      if (backupDir) {
        removeDirectBackup(backupDir);
        this.repos.subAgents.setDirectBackupPath(subAgent.id, null);
      }
    }
    if (!updated) return null;
    if (shouldAutoArchive) {
      this.archiveSupersededAncestors(updated);
    }
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: project.id,
      subAgentId: subAgent.id,
      payload: { card: enriched },
    });
    return enriched;
  }

  /** Called from `LifecycleService.submitWorkerHandoff`. When `deferReviewStatus` is true (active CLI turn still closing), records payload without prematurely flipping status to `review`. */
  public onWorkerHandoff(input: {
    project: ProjectRecord;
    subAgent: SubAgentDTO;
    summaryMd: string;
    changedFiles: string[];
    verifyPassed: boolean | null;
    diffAdd: number;
    diffDel: number;
    cardDiffAdd?: number | null;
    cardDiffDel?: number | null;
    cardBaseCommit?: string | null;
    headCommit?: string | null;
    deferReviewStatus?: boolean;
  }): TaskCardDTO | null {
    const { project, subAgent, deferReviewStatus } = input;
    if (subAgent.activeReleaseId) return null;
    // Standing direct-chat companions (`bypassOrchestrator: true` / `agentRole === "companion"`)
    // never linger pinned in Active `review` cards blocking user attention.
    if (isCompanionAgentLike(subAgent)) {
      const existing = this.repos.taskCards.findActiveBySubAgent(subAgent.id);
      if (!existing) return null;
      const now = Date.now();
      const settled = this.repos.taskCards.update(existing.id, {
        status: "archived",
        archivedAt: now,
        releaseId: null,
        livePhase: null,
        liveSummary: null,
        feedbackMd: input.summaryMd.trim() || existing.feedbackMd,
        changedFiles: input.changedFiles,
      });
      if (!settled) return null;
      const enriched = this.enrichCard(settled);
      this.journal.append({
        type: "taskCard.updated",
        projectId: project.id,
        subAgentId: subAgent.id,
        payload: { card: enriched },
      });
      return enriched;
    }
    const nextStatus: TaskCardStatus = deferReviewStatus ? "running" : "review";
    let card = this.repos.taskCards.findActiveBySubAgent(subAgent.id);
    if (!card) {
      const { seq, code } = this.repos.projects.allocateCardSeq(project.id);
      const prev = this.repos.taskCards.findLatestBySubAgent(subAgent.id);
      const cardBaseCommit = resolveWorktreeHeadBaseline(subAgent, input.cardBaseCommit);
      card = this.repos.taskCards.create({
        projectId: project.id,
        seq,
        code,
        subAgentId: subAgent.id,
        workerCode: subAgent.code,
        fromCardId: prev?.id ?? null,
        kind: inferCardKind(project, subAgent),
        title: deriveRoundTitle(subAgent.checklist ?? [], subAgent.taskTitle),
        goalSummary: subAgent.taskSummary ?? null,
        items: checklistToCardItems(subAgent.checklist ?? []),
        status: nextStatus,
        cliDriver: subAgent.cliDriver,
        modelId: subAgent.modelId ?? null,
        thinking: subAgent.thinking ?? null,
        branch: subAgent.branch,
        baseCommit: subAgent.baseCommit,
        headCommit: input.headCommit ?? subAgent.headCommit,
        cardBaseCommit,
      });
    }
    const affectedChannels = inferAffectedChannels(
      project,
      input.changedFiles,
      this.repos.releaseChannels,
    );
    const hasExplicitCardNet =
      typeof input.cardDiffAdd === "number" &&
      Number.isFinite(input.cardDiffAdd) &&
      typeof input.cardDiffDel === "number" &&
      Number.isFinite(input.cardDiffDel);
    const updated = this.repos.taskCards.update(card.id, {
      status: deferReviewStatus ? card.status : "review",
      livePhase: null,
      liveSummary: null,
      cliDriver: subAgent.cliDriver,
      modelId: subAgent.modelId ?? null,
      thinking: subAgent.thinking ?? null,
      branch: subAgent.branch,
      feedbackMd: input.summaryMd.trim() || card.feedbackMd,
      items: checklistToCardItems(subAgent.checklist ?? []).length > 0
        ? checklistToCardItems(subAgent.checklist ?? [])
        : card.items,
      diffAdd: input.diffAdd,
      diffDel: input.diffDel,
      ...(hasExplicitCardNet
        ? { cardDiffAdd: input.cardDiffAdd!, cardDiffDel: input.cardDiffDel! }
        : {}),
      changedFiles: input.changedFiles,
      verifyPassed: input.verifyPassed,
      headCommit: input.headCommit ?? subAgent.headCommit ?? card.headCommit,
      affectedChannels,
    })!;
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: project.id,
      subAgentId: subAgent.id,
      payload: { card: enriched },
    });
    return enriched;
  }

  /**
   * Called inside `MergePipeline` Step 4 once the Worker branch is merged & verified onto `main`.
   * Seals the round card idempotently (keyed by original `cardId` / `mergedCommit` so retries or
   * cancelled merges never clone duplicate `merged_unreleased` cards):
   * - Code repo worktree cards with product changes → `merged_unreleased` (pending Release)
   * - Non-code / chat / pure-docs / pure-test cards → `archived` directly (auto-exempt)
   */
  public onWorkerMerged(input: {
    project: ProjectRecord;
    subAgent: SubAgentDTO;
    cardId?: string | null;
    mergedCommit: string;
    baseCommit?: string | null;
    commits: string[];
    commitEntries?: TaskCardCommitEntryDTO[];
    changedFiles: string[];
    diffAdd: number;
    diffDel: number;
    cardDiffAdd?: number | null;
    cardDiffDel?: number | null;
    verifyPassed: boolean;
  }): TaskCardDTO {
    const { project, subAgent } = input;
    const now = Date.now();
    const normalizedMergedCommit = input.mergedCommit.trim();

    // Strict idempotency guard: if this exact mergedCommit was ALREADY sealed on a card in this
    // project (e.g. anna_trigger_merge retry after cancel/timeout), update/return that card in place
    // and NEVER allocate a duplicate C-xxx+1 card.
    const existingByCommit = normalizedMergedCommit
      ? this.repos.taskCards.findByProjectAndMergedCommit(project.id, normalizedMergedCommit)
      : null;
    if (existingByCommit) {
      if (
        existingByCommit.status === "released" ||
        existingByCommit.status === "archived" ||
        existingByCommit.status === "releasing" ||
        existingByCommit.status === "discarded"
      ) {
        return this.enrichCard(existingByCommit);
      }
      const effectiveChangedFiles =
        input.changedFiles.length > 0 ? input.changedFiles : existingByCommit.changedFiles;
      const inferredExisting = inferAffectedChannelsDetailed(
        project,
        effectiveChangedFiles,
        this.repos.releaseChannels,
      );
      const isAutoExempt =
        project.botKind !== "dev" ||
        existingByCommit.kind !== "code" ||
        inferredExisting.autoExempt;
      const nextStatus: TaskCardStatus = isAutoExempt ? "archived" : "merged_unreleased";
      const updatedExisting = this.repos.taskCards.update(existingByCommit.id, {
        status: nextStatus,
        livePhase: null,
        liveSummary: null,
        changedFiles: effectiveChangedFiles,
        affectedChannels: inferredExisting.affectedChannels,
        diffAdd:
          input.diffAdd > 0 || input.diffDel > 0 ? input.diffAdd : existingByCommit.diffAdd,
        diffDel:
          input.diffAdd > 0 || input.diffDel > 0 ? input.diffDel : existingByCommit.diffDel,
        ...(typeof input.cardDiffAdd === "number" && typeof input.cardDiffDel === "number"
          ? { cardDiffAdd: input.cardDiffAdd, cardDiffDel: input.cardDiffDel }
          : {}),
        verifyPassed: input.verifyPassed,
        ...(isAutoExempt ? { archivedAt: existingByCommit.archivedAt ?? now, releaseId: null } : {}),
      })!;
      const enrichedExisting = this.enrichCard(updatedExisting);
      this.journal.append({
        type: "taskCard.updated",
        projectId: project.id,
        subAgentId: subAgent.id,
        payload: { card: enrichedExisting },
      });
      return enrichedExisting;
    }

    let card =
      (input.cardId ? this.repos.taskCards.getById(input.cardId) : null) ??
      this.repos.taskCards.findActiveBySubAgent(subAgent.id);

    // Second idempotency guard: if no active card exists and this merge has 0 new diff/files while
    // the slot's latest card is already sealed (`merged_unreleased` / `archived` / `released`),
    // return that existing card instead of cloning a phantom duplicate.
    if (!card) {
      const prev = this.repos.taskCards.findLatestBySubAgent(subAgent.id);
      const isNoOpRetry =
        prev !== null &&
        SEALED_CARD_STATUSES.has(prev.status) &&
        ((normalizedMergedCommit && prev.mergedCommit === normalizedMergedCommit) ||
          (input.baseCommit && normalizedMergedCommit && input.baseCommit === normalizedMergedCommit) ||
          (input.changedFiles.length === 0 && input.diffAdd === 0 && input.diffDel === 0));
      if (isNoOpRetry && prev) {
        return this.enrichCard(prev);
      }

      const { seq, code } = this.repos.projects.allocateCardSeq(project.id);
      card = this.repos.taskCards.create({
        projectId: project.id,
        seq,
        code,
        subAgentId: subAgent.id,
        workerCode: subAgent.code,
        fromCardId: prev?.id ?? null,
        kind: inferCardKind(project, subAgent),
        title: deriveRoundTitle(subAgent.checklist ?? [], subAgent.taskTitle),
        goalSummary: subAgent.taskSummary ?? null,
        items: checklistToCardItems(subAgent.checklist ?? []),
        feedbackMd: subAgent.handoffSummaryMd ?? null,
        status: "running",
        cliDriver: subAgent.cliDriver,
        modelId: subAgent.modelId ?? null,
        thinking: subAgent.thinking ?? null,
        branch: subAgent.branch,
        baseCommit: input.baseCommit ?? subAgent.baseCommit,
        headCommit: input.mergedCommit,
      });
    }

    const effectiveChangedFiles =
      input.changedFiles.length > 0 ? input.changedFiles : card.changedFiles;
    const inferredMerged = inferAffectedChannelsDetailed(
      project,
      effectiveChangedFiles,
      this.repos.releaseChannels,
    );
    const affectedChannels = inferredMerged.affectedChannels;
    const checkedItems: TaskCardItemDTO[] = backfillChecklistCommitShas(
      card.items.map((it) => ({
        ...it,
        checked: true,
        updatedAt: now,
      })),
      input.commitEntries,
    );
    const isAutoExempt =
      project.botKind !== "dev" ||
      card.kind !== "code" ||
      inferredMerged.autoExempt;
    const finalStatus: TaskCardStatus = isAutoExempt ? "archived" : "merged_unreleased";

    const hasMergedCardNet =
      typeof input.cardDiffAdd === "number" &&
      Number.isFinite(input.cardDiffAdd) &&
      typeof input.cardDiffDel === "number" &&
      Number.isFinite(input.cardDiffDel);
    const fallbackSameBaseNet =
      !hasMergedCardNet &&
      card.cardBaseCommit &&
      (card.cardBaseCommit === input.baseCommit || card.cardBaseCommit === card.baseCommit);

    const updated = this.repos.taskCards.update(card.id, {
      status: finalStatus,
      livePhase: null,
      liveSummary: null,
      items: checkedItems,
      feedbackMd: card.feedbackMd ?? subAgent.handoffSummaryMd ?? null,
      baseCommit: input.baseCommit ?? card.baseCommit ?? subAgent.baseCommit,
      headCommit: input.mergedCommit,
      mergedCommit: input.mergedCommit,
      commits: input.commits.length > 0 ? input.commits : [input.mergedCommit],
      ...(input.commitEntries && input.commitEntries.length > 0
        ? { commitEntries: input.commitEntries }
        : {}),
      changedFiles: effectiveChangedFiles,
      diffAdd: input.diffAdd,
      diffDel: input.diffDel,
      ...(hasMergedCardNet
        ? { cardDiffAdd: input.cardDiffAdd!, cardDiffDel: input.cardDiffDel! }
        : fallbackSameBaseNet
          ? { cardDiffAdd: input.diffAdd, cardDiffDel: input.diffDel }
          : {}),
      verifyPassed: input.verifyPassed,
      affectedChannels,
      mergedAt: now,
      ...(isAutoExempt ? { archivedAt: now, releaseId: null } : {}),
    })!;
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: project.id,
      subAgentId: subAgent.id,
      payload: { card: enriched },
    });
    this.onProjectUpdated?.(project);
    this.archiveSupersededAncestors(updated);
    this.archiveSlotZombies({
      projectId: project.id,
      subAgent,
      keepCardId: updated.id,
      supersededByCode: updated.code,
    });
    return enriched;
  }

  public onWorkerProgressUpdate(input: {
    project: ProjectRecord;
    subAgent: SubAgentDTO;
    phase?: TaskCardLivePhase | null;
    summary: string;
  }): TaskCardDTO | null {
    if (input.subAgent.activeReleaseId) return null;
    const card = this.repos.taskCards.findActiveBySubAgent(input.subAgent.id);
    if (!card) return null;
    const cleanSummary = input.summary.replace(/\s+/g, " ").trim().slice(0, 160);
    const nextPhase = input.phase ?? card.livePhase ?? null;
    const nextStatus: TaskCardStatus =
      nextPhase === "blocked"
        ? "blocked"
        : isRecoveringFromFailureOrBlocked(card) && input.phase != null && input.phase !== "blocked"
          ? "running"
          : card.status;
    const clearRecoveryFeedback =
      nextStatus === "running" && isRecoveringFromFailureOrBlocked(card) && card.feedbackMd !== null;
    const updated = this.repos.taskCards.update(card.id, {
      status: nextStatus,
      livePhase: nextPhase,
      liveSummary: cleanSummary || null,
      ...(clearRecoveryFeedback ? { feedbackMd: null } : {}),
    });
    if (!updated) return null;
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: input.project.id,
      subAgentId: input.subAgent.id,
      payload: { card: enriched },
    });
    return enriched;
  }

  /**
   * `anna_send_to_worker` follow-up / `steer` / `rework` on an existing round: writes a refined one-line
   * summary of the newest instruction into the active card's `liveSummary` and broadcasts
   * `taskCard.updated`, so desktop / mobile reflect the course correction without ANNA re-posting it.
   */
  public onWorkerInstructionSent(input: {
    project: ProjectRecord;
    subAgent: SubAgentDTO;
    instruction: string;
    mode?: "queue" | "steer" | "rework" | null;
  }): TaskCardDTO | null {
    if (input.subAgent.activeReleaseId) return null;
    const card = this.repos.taskCards.findActiveBySubAgent(input.subAgent.id);
    if (!card) return null;
    const refined = refineInstructionSummary(input.instruction).replace(/^(?:纠偏|追问|返工|续派)\s*[：:]\s*/, "");
    if (!refined) return null;
    const label = input.mode === "steer" ? "纠偏" : input.mode === "rework" ? "返工" : "追问";
    const liveSummary = `${label}：${refined}`.slice(0, 160);
    if ((card.liveSummary ?? null) === liveSummary) return this.enrichCard(card);
    const updated = this.repos.taskCards.update(card.id, { liveSummary });
    if (!updated) return null;
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: input.project.id,
      subAgentId: input.subAgent.id,
      payload: { card: enriched },
    });
    return enriched;
  }

  public onWorkerStatusMirror(input: {
    project: ProjectRecord;
    subAgent: SubAgentDTO;
    status: "running" | "blocked" | "waiting" | "review" | "failed" | "discarded" | "archived";
    feedbackMd?: string | null;
    livePhase?: TaskCardLivePhase | null;
    liveSummary?: string | null;
  }): TaskCardDTO | null {
    if (input.subAgent.activeReleaseId) return null;
    const card = this.repos.taskCards.findActiveBySubAgent(input.subAgent.id);
    if (!card) return null;
    const effectiveStatus =
      isCompanionAgentLike(input.subAgent) &&
      (input.status === "review" || input.status === "waiting")
        ? "archived"
        : input.status;
    const now = Date.now();
    const clearLive =
      effectiveStatus === "review" ||
      effectiveStatus === "waiting" ||
      effectiveStatus === "failed" ||
      effectiveStatus === "discarded" ||
      effectiveStatus === "archived";
    const recoveringToRunning =
      effectiveStatus === "running" && isRecoveringFromFailureOrBlocked(card);
    const nextLivePhase =
      input.livePhase !== undefined
        ? input.livePhase
        : effectiveStatus === "blocked"
          ? "blocked"
          : clearLive || recoveringToRunning
            ? null
            : card.livePhase ?? null;
    const nextLiveSummary =
      input.liveSummary !== undefined
        ? input.liveSummary
        : clearLive || recoveringToRunning
          ? null
          : card.liveSummary ?? null;
    const clearRecoveryFeedback =
      input.feedbackMd === undefined && recoveringToRunning && card.feedbackMd !== null;
    const nextItems = checklistToCardItems(input.subAgent.checklist ?? []);
    const nextDiffAdd =
      effectiveStatus === "running" && card.status === "failed"
        ? input.subAgent.diffAdd
        : input.subAgent.diffAdd || card.diffAdd;
    const nextDiffDel =
      effectiveStatus === "running" && card.status === "failed"
        ? input.subAgent.diffDel
        : input.subAgent.diffDel || card.diffDel;

    // Avoid redundant DB writes & event broadcasts when already in identical running state
    if (
      card.status === effectiveStatus &&
      (card.livePhase ?? null) === nextLivePhase &&
      (card.liveSummary ?? null) === nextLiveSummary &&
      input.feedbackMd === undefined &&
      !clearRecoveryFeedback &&
      card.diffAdd === nextDiffAdd &&
      card.diffDel === nextDiffDel &&
      card.cliDriver === input.subAgent.cliDriver &&
      (card.modelId ?? null) === (input.subAgent.modelId ?? null)
    ) {
      return this.enrichCard(card);
    }

    const updated = this.repos.taskCards.update(card.id, {
      status: effectiveStatus,
      livePhase: nextLivePhase,
      liveSummary: nextLiveSummary,
      cliDriver: input.subAgent.cliDriver,
      modelId: input.subAgent.modelId ?? null,
      thinking: input.subAgent.thinking ?? null,
      ...(nextItems.length > 0 ? { items: nextItems } : {}),
      ...(input.feedbackMd !== undefined
        ? { feedbackMd: input.feedbackMd }
        : clearRecoveryFeedback
          ? { feedbackMd: null }
          : {}),
      ...(effectiveStatus === "discarded" || effectiveStatus === "archived"
        ? { archivedAt: now, releaseId: null }
        : {}),
      diffAdd: nextDiffAdd,
      diffDel: nextDiffDel,
      headCommit: input.subAgent.headCommit ?? card.headCommit,
    });
    if (!updated) return null;
    if (effectiveStatus === "archived") {
      this.archiveSupersededAncestors(updated);
    }
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: input.project.id,
      subAgentId: input.subAgent.id,
      payload: { card: enriched },
    });
    return enriched;
  }

  /**
   * Idempotent boot-time seed backfill: scans legacy active Workers (`running | review | failed`)
   * that predate Briefing V2 (zero rows in `task_cards`) and creates 1 initial `C-xxx` card per slot.
   */
  public backfillActiveWorkersOnBoot(): number {
    const projectsById = new Map(this.repos.projects.list(false).map((p) => [p.id, p]));
    const candidates = this.repos.subAgents
      .listByStatus(["running", "review", "failed"])
      .filter((sa) => sa.archivedAt == null && !sa.merged);
    let createdCount = 0;
    for (const sa of candidates) {
      if (isCompanionAgentLike(sa)) continue;
      const project = projectsById.get(sa.projectId);
      if (!project || project.status === "archived") continue;
      if (this.repos.taskCards.findLatestBySubAgent(sa.id)) continue;
      const { seq, code } = this.repos.projects.allocateCardSeq(project.id);
      const cardStatus: TaskCardStatus =
        sa.status === "review" ? "review" : sa.status === "failed" ? "failed" : "running";
      const card = this.repos.taskCards.create({
        projectId: project.id,
        seq,
        code,
        subAgentId: sa.id,
        workerCode: sa.code,
        kind: inferCardKind(project, sa),
        title: deriveRoundTitle(sa.checklist ?? [], sa.taskTitle),
        goalSummary: sa.taskSummary ?? null,
        items: checklistToCardItems(sa.checklist ?? []),
        feedbackMd: sa.handoffSummaryMd ?? null,
        status: cardStatus,
        cliDriver: sa.cliDriver,
        modelId: sa.modelId ?? null,
        thinking: sa.thinking ?? null,
        branch: sa.branch,
        baseCommit: sa.baseCommit,
        headCommit: sa.headCommit,
        diffAdd: sa.diffAdd,
        diffDel: sa.diffDel,
        verifyPassed: sa.verifyPassed,
      });
      this.journal.append({
        type: "taskCard.created",
        projectId: project.id,
        subAgentId: sa.id,
        payload: { card: this.enrichCard(card) },
      });
      createdCount += 1;
    }
    return createdCount;
  }

  /**
   * Archives any lingering active non-running cards when an agent is promoted/toggled into a
   * free direct-chat standing companion (`bypassOrchestrator: true` / `agentRole === "companion"`),
   * while protecting worktree cards with unmerged code changes.
   */
  public settleCompanionActiveCards(subAgent: SubAgentDTO): number {
    if (!isCompanionAgentLike(subAgent)) return 0;
    const now = Date.now();
    const actives = this.repos.taskCards.listActiveBySubAgent(subAgent.id);
    let settledCount = 0;
    for (const card of actives) {
      if (card.status === "running") continue;
      if (card.isolationMode === "worktree" && this.hasUnmergedReviewChanges(card, subAgent)) {
        continue;
      }
      const updated = this.repos.taskCards.update(card.id, {
        status: "archived",
        archivedAt: now,
        releaseId: null,
        livePhase: null,
        liveSummary: null,
      });
      if (updated) {
        settledCount += 1;
        this.journal.append({
          type: "taskCard.updated",
          projectId: updated.projectId,
          subAgentId: subAgent.id,
          payload: { card: this.enrichCard(updated) },
        });
      }
    }
    return settledCount;
  }

  /**
   * Creative / General Delivery Track one-click accept & archive (`确认收货（归档）`):
   * - Marks all card checklist items checked (`done`) and archives the card with `releaseId: null`
   *   (never enters Pending Release).
   * - Marks all unarchived checklist items on the bound Worker `done` + archived and cleanly
   *   returns the Worker to `waiting` standby (clearing any stale error flags), broadcasting both
   *   `subagent.updated` and `taskCard.updated`.
   */
  public confirmDeliveryCard(
    cardId: string,
    reason?: string,
  ): { card: TaskCardDTO; subAgent: SubAgentDTO | null } {
    const card = this.repos.taskCards.getById(cardId);
    if (!card) {
      throw new AnnaRpcError("NOT_FOUND", `TaskCard ${cardId} not found`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (card.status === "released") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `TaskCard ${card.code} is already settled in a release`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const project = this.repos.projects.getById(card.projectId);
    const now = Date.now();
    const trimmedReason = reason?.trim();
    const nextFeedback =
      trimmedReason && card.feedbackMd
        ? `${card.feedbackMd}\n\n[确认收货归档] ${trimmedReason}`
        : trimmedReason
          ? `[确认收货归档] ${trimmedReason}`
          : card.feedbackMd;
    const allExempted = Array.from(
      new Set([...(card.exemptedChannels ?? []), ...card.affectedChannels]),
    );
    const checkedItems: TaskCardItemDTO[] = card.items.map((it) => ({
      ...it,
      checked: true,
      updatedAt: now,
    }));

    let updatedSubAgent: SubAgentDTO | null = null;
    if (card.subAgentId) {
      const sa = this.repos.subAgents.getById(card.subAgentId);
      if (
        sa &&
        sa.archivedAt == null &&
        sa.status !== "archived" &&
        sa.status !== "discarded" &&
        sa.status !== "pending_gc"
      ) {
        const nextChecklist = (sa.checklist ?? []).map((it) =>
          it.archived
            ? it
            : {
                ...it,
                status: "done" as const,
                archived: true,
                archivedAt: now,
                updatedAt: now,
              },
        );
        if (sa.isolationMode === "direct") {
          const backupDir = this.repos.subAgents.getDirectBackupPath(sa.id);
          if (backupDir) {
            removeDirectBackup(backupDir);
            this.repos.subAgents.setDirectBackupPath(sa.id, null);
          }
        }
        updatedSubAgent =
          this.repos.subAgents.update(sa.id, {
            ...(sa.status !== "running"
              ? {
                  status: "waiting" as const,
                  lastErrorCategory: null,
                  lastErrorCode: null,
                  lastErrorMessage: null,
                  lastErrorRecoveryHint: null,
                  lastErrorAt: null,
                  lastErrorRecoverable: null,
                }
              : {}),
            checklist: nextChecklist,
          }) ?? sa;
        this.journal.append({
          type: "subagent.updated",
          projectId: updatedSubAgent.projectId,
          subAgentId: updatedSubAgent.id,
          payload: { subAgent: updatedSubAgent },
        });
      }
    }

    const updated = this.repos.taskCards.update(card.id, {
      status: "archived",
      archivedAt: now,
      releaseId: null,
      livePhase: null,
      liveSummary: null,
      items: checkedItems,
      exemptedChannels: allExempted,
      feedbackMd: nextFeedback,
    })!;
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: card.projectId,
      ...(card.subAgentId ? { subAgentId: card.subAgentId } : {}),
      payload: { card: enriched },
    });
    this.archiveSupersededAncestors(updated);
    if (project) {
      this.onProjectUpdated?.(project);
    }
    return { card: enriched, subAgent: updatedSubAgent };
  }

  /**
   * Lightweight "免发版归档" (exempt from release) for docs/test-only code cards, non-code cards,
   * or specific release channels (`channels?: string[]` in Release V2.5 §5.2(4)).
   * - Without `channels`: exempts the entire card and archives immediately.
   * - With `channels`: adds those channels to `exemptedChannels` and transitions the card to
   *   `released` / `archived` once all required channels are covered (otherwise stays `merged_unreleased`).
   */
  public archiveExemptCard(cardId: string, reason?: string, channels?: string[]): TaskCardDTO {
    const card = this.repos.taskCards.getById(cardId);
    if (!card) {
      throw new AnnaRpcError("NOT_FOUND", `TaskCard ${cardId} not found`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (card.status === "released") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `TaskCard ${card.code} is already settled in a release`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const requestedChannels = (channels ?? []).map((c) => c.trim()).filter(Boolean);
    if (requestedChannels.length === 0 && !SEALED_CARD_STATUSES.has(card.status)) {
      return this.confirmDeliveryCard(cardId, reason).card;
    }
    const project = this.repos.projects.getById(card.projectId);
    const now = Date.now();
    const trimmedReason = reason?.trim();

    if (requestedChannels.length > 0 && card.status === "merged_unreleased" && project) {
      const formalChannels = resolveProjectFormalChannels(project, this.repos.releaseChannels);
      const canonExempted = requestedChannels
        .map((c) => canonicalizeChannelId(c, formalChannels))
        .filter(Boolean);
      const mergedExempted = Array.from(
        new Set([
          ...(card.exemptedChannels ?? []).map((c) => canonicalizeChannelId(c, formalChannels)),
          ...canonExempted,
        ]),
      ).filter(Boolean);

      const coverage = computeCardChannelCoverage(
        {
          affectedChannels: card.affectedChannels,
          releasedChannels: card.releasedChannels,
          exemptedChannels: mergedExempted,
        },
        formalChannels,
      );
      const note = trimmedReason
        ? `[免发版:${canonExempted.join(",")}] ${trimmedReason}`
        : `[免发版:${canonExempted.join(",")}]`;
      const nextFeedback = card.feedbackMd
        ? card.feedbackMd.includes(note)
          ? card.feedbackMd
          : `${card.feedbackMd}\n\n${note}`
        : note;

      const updated = this.repos.taskCards.update(card.id, {
        exemptedChannels: mergedExempted,
        feedbackMd: nextFeedback,
        ...(coverage.allCovered
          ? {
              status: coverage.allExemptOnly ? "archived" : "released",
              ...(coverage.allExemptOnly ? {} : { releasedAt: now }),
              archivedAt: now,
            }
          : {}),
      })!;
      const enriched = this.enrichCard(updated);
      this.journal.append({
        type: "taskCard.updated",
        projectId: card.projectId,
        ...(card.subAgentId ? { subAgentId: card.subAgentId } : {}),
        payload: { card: enriched },
      });
      if (coverage.allCovered) {
        this.archiveSupersededAncestors(updated);
      }
      this.onProjectUpdated?.(project);
      return enriched;
    }

    const nextFeedback =
      trimmedReason && card.feedbackMd
        ? `${card.feedbackMd}\n\n[免发版归档] ${trimmedReason}`
        : trimmedReason
          ? `[免发版归档] ${trimmedReason}`
          : card.feedbackMd;
    const allExempted = Array.from(
      new Set([...(card.exemptedChannels ?? []), ...card.affectedChannels]),
    );
    const updated = this.repos.taskCards.update(card.id, {
      status: "archived",
      archivedAt: now,
      exemptedChannels: allExempted,
      feedbackMd: nextFeedback,
    })!;
    const enriched = this.enrichCard(updated);
    this.journal.append({
      type: "taskCard.updated",
      projectId: card.projectId,
      ...(card.subAgentId ? { subAgentId: card.subAgentId } : {}),
      payload: { card: enriched },
    });
    this.archiveSupersededAncestors(updated);
    if (project) {
      this.onProjectUpdated?.(project);
    }
    return enriched;
  }

  /**
   * Idempotent boot-time reconciliation cleaning up zombie `task_cards`:
   * 1. Non-code / zero-diff `direct` cards whose Worker has already returned to `waiting` (or archived/merged)
   *    with all checklist/card items completed → silently archive.
   * 2. Stale `failed` / `blocked` cards belonging to a Worker slot that already has a newer merged card
   *    (`merged_unreleased | releasing | released | archived` with `mergedAt`/`mergedCommit` and `seq > old.seq`)
   *    → silently archive with `superseded by C-xxx`.
   * 3. Any `failed` / `blocked` ancestor cards on a `fromCardId` chain whose successor is already merged/archived
   *    → silently archive with `superseded by C-xxx`.
   */
  public reconcileZombieCardsOnBoot(): number {
    const allCards = this.repos.taskCards.list({ limit: 500 });
    if (allCards.length === 0) return 0;
    const now = Date.now();
    let archivedCount = 0;
    const alreadyArchivedIds = new Set<string>();

    const archiveSilently = (card: TaskCardDTO, note?: string) => {
      if (alreadyArchivedIds.has(card.id)) return;
      alreadyArchivedIds.add(card.id);
      const updated = this.repos.taskCards.update(card.id, {
        status: "archived",
        archivedAt: now,
        livePhase: null,
        liveSummary: null,
        ...(note ? { feedbackMd: this.appendCardNote(card.feedbackMd, note) } : {}),
      });
      if (updated) {
        archivedCount += 1;
        this.journal.append({
          type: "taskCard.updated",
          projectId: updated.projectId,
          ...(updated.subAgentId ? { subAgentId: updated.subAgentId } : {}),
          payload: { card: this.enrichCard(updated) },
        });
      }
    };

    const latestMergedBySlot = new Map<string, TaskCardDTO>();
    for (const c of allCards) {
      if (!c.subAgentId) continue;
      const isMergedCard =
        c.status === "merged_unreleased" ||
        c.status === "releasing" ||
        c.status === "released" ||
        (c.status === "archived" && (c.mergedAt != null || Boolean(c.mergedCommit)));
      if (!isMergedCard) continue;
      const prev = latestMergedBySlot.get(c.subAgentId);
      if (!prev || c.seq > prev.seq) {
        latestMergedBySlot.set(c.subAgentId, c);
      }
    }

    const saCache = new Map<string, SubAgentDTO | null>();
    const getSa = (id: string | null): SubAgentDTO | null => {
      if (!id) return null;
      if (!saCache.has(id)) saCache.set(id, this.repos.subAgents.getById(id));
      return saCache.get(id) ?? null;
    };

    for (const card of allCards) {
      if (SEALED_CARD_STATUSES.has(card.status) || card.status === "todo") continue;

      // Rule 2: Older failed/blocked card on a slot that already has a newer merged card.
      if (card.subAgentId && (card.status === "failed" || card.status === "blocked")) {
        const newerMerged = latestMergedBySlot.get(card.subAgentId);
        if (newerMerged && newerMerged.seq > card.seq) {
          archiveSilently(card, `superseded by ${newerMerged.code}`);
          continue;
        }
      }

      // Rule 1: Non-code card whose Worker is back in `waiting` (or terminal) and all checklist items are done,
      // OR standing companion card (`bypassOrchestrator: true` / `agentRole === "companion"`) not running.
      const sa = getSa(card.subAgentId);
      if (sa && isCompanionAgentLike(sa) && card.status !== "running") {
        if (!(card.isolationMode === "worktree" && this.hasUnmergedReviewChanges(card, sa))) {
          archiveSilently(card);
          continue;
        }
      }
      const isNonCode = card.kind !== "code" || sa?.isolationMode === "direct";
      const workerIdleOrDone =
        !sa ||
        sa.status === "waiting" ||
        sa.merged ||
        sa.archivedAt != null ||
        ["ok", "archived", "discarded"].includes(sa.status);
      if (isNonCode && workerIdleOrDone) {
        const activeChecklist = (sa?.checklist ?? []).filter((it) => !it.archived);
        const checklistAllDone =
          activeChecklist.length > 0 && activeChecklist.every((it) => it.status === "done");
        const cardItemsAllChecked =
          card.items.length > 0 && card.items.every((it) => it.checked);
        const noUnfinishedChecklist = activeChecklist.every((it) => it.status === "done");
        if (
          (checklistAllDone || (cardItemsAllChecked && noUnfinishedChecklist)) &&
          !this.hasUnmergedReviewChanges(card, sa)
        ) {
          archiveSilently(card);
        }
      }
    }

    // Rule 3: Relay-chain cleanup for already-merged/archived successors whose ancestors are still failed/blocked.
    for (const card of allCards) {
      if (
        card.fromCardId &&
        (card.status === "merged_unreleased" ||
          card.status === "releasing" ||
          card.status === "released" ||
          card.status === "archived")
      ) {
        archivedCount += this.archiveSupersededAncestors(card);
      }
    }

    return archivedCount;
  }
}
