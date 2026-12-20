import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  BotKind,
  BotModelConfigDTO,
  CliDriverId,
  PermissionMode,
  ProjectDetailDTO,
  ProjectMemoryPanelDTO,
  ProjectReleaseSyncSummaryDTO,
  ProjectRoleOverrideDTO,
  ProjectSummaryDTO,
  ReleaseProfileDTO,
} from "@anna/shared";
import { AnnaRpcError, JSON_RPC_ERRORS, resolveRoleIdAlias } from "@anna/shared";
import type { AnnaPaths } from "../config/paths.ts";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { ProjectRecord } from "../db/repos/project.repo.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import {
  buildProjectLogoUrl,
  detectProjectLogo,
  pickProjectColor,
} from "../config/logo-detector.ts";
import {
  inspectProjectGit,
  previewProjectGitInit,
  safeInitProjectGit,
  type GitInitPreview,
} from "../worktree/manager.ts";
import {
  ensureProjectReleasesManifest,
  resolveMergedProjectReleaseProfiles,
} from "./release-service.ts";
import { slugify } from "../utils/id.ts";

/** Global orchestrator handles reserved for system bots (never assignable to managed projects). */
export const RESERVED_PROJECT_SLUGS = new Set<string>(["anna"]);

/**
 * Normalizes a candidate project slug and avoids global reserved handles (e.g. `@anna` -> `project-anna`).
 */
export function normalizeProjectBaseSlug(rawSlug: string): string {
  const normalized = rawSlug.trim().toLowerCase();
  if (!normalized) return "project";
  if (RESERVED_PROJECT_SLUGS.has(normalized)) {
    return normalized === "anna" ? "project-anna" : `project-${normalized}`;
  }
  return normalized;
}

/** How a new project's git repository was set up (dev bots need git for sub-agent worktrees). */
export type ProjectGitSetupReport =
  /** ops / daily bots: git is not required. */
  | { status: "not_applicable" }
  /** The folder already was a repository with a commit (left untouched). */
  | { status: "ready" }
  /** Empty / new folder: safely initialized right away (nothing of the user's to commit). */
  | { status: "initialized"; wroteGitignore: boolean; committedCount: number; headCommit: string }
  /** Populated non-git folder: NOT initialized — a decision card asks the user first. */
  | {
      status: "pending_decision";
      decisionId: string | null;
      candidateCount: number | null;
      message: string;
    };

/** Raises (idempotently) the 「此目录不是 Git 仓库」 decision card; returns its id. */
export type GitInitDecisionRequester = (
  projectId: string,
  context?: { preview?: GitInitPreview | null; note?: string },
) => Promise<string | null>;

export interface RuntimeUrlProvider {
  getHttpUrl(): string;
  getAuthToken(): string;
}

export class ProjectService {
  private readonly sqlite: AnnaSqlite;
  private readonly repos: Repositories;
  private readonly journal: EventJournal;
  private readonly urlProvider: RuntimeUrlProvider;
  private readonly paths: AnnaPaths;
  private gitInitDecisionRequester?: GitInitDecisionRequester;
  private releaseSyncProvider?: (record: ProjectRecord) => ProjectReleaseSyncSummaryDTO | undefined;

  constructor(
    sqlite: AnnaSqlite,
    repos: Repositories,
    journal: EventJournal,
    urlProvider: RuntimeUrlProvider,
    paths: AnnaPaths,
  ) {
    this.sqlite = sqlite;
    this.repos = repos;
    this.journal = journal;
    this.urlProvider = urlProvider;
    this.paths = paths;
  }

  public setGitInitDecisionRequester(fn: GitInitDecisionRequester): void {
    this.gitInitDecisionRequester = fn;
  }

  public setReleaseSyncProvider(
    fn: (record: ProjectRecord) => ProjectReleaseSyncSummaryDTO | undefined,
  ): void {
    this.releaseSyncProvider = fn;
  }

  public toProjectSummary(
    record: ProjectRecord,
    opts?: { includeHistoricalSubAgents?: boolean },
  ): ProjectSummaryDTO {
    // Default to active-only SQL filtering so high-frequency `project.updated` broadcasts and
    // overview lists never deserialize / emit 150+ historical archived Workers (~938 KB spike).
    const includeHistorical = opts?.includeHistoricalSubAgents === true;
    const subAgents = includeHistorical
      ? this.repos.subAgents.list({ projectId: record.id })
      : this.repos.subAgents.list({ projectId: record.id, activeOnly: true });
    const pendingDecisionsCount = this.repos.decisions.countPending(record.id);

    return {
      id: record.id,
      name: record.name,
      slug: record.slug,
      handle: record.slug,
      rootPath: record.rootPath,
      defaultBranch: record.defaultBranch,
      integrationBranch: record.integrationBranch,
      botKind: record.botKind,
      groupId: record.groupId,
      sortOrder: record.sortOrder,
      avatarId: record.avatarId,
      description: record.description,
      systemPrompt: record.systemPrompt,
      permissionPolicy: record.permissionPolicy,
      modelConfig: record.modelConfig,
      color: record.color,
      logoPath: record.logoPath,
      logoUrl: buildProjectLogoUrl(
        this.urlProvider.getHttpUrl(),
        record.id,
        record.logoPath,
        this.urlProvider.getAuthToken(),
        record.updatedAt,
      ),
      orchestratorCli: record.orchestratorCli,
      orchestratorStatus: record.orchestratorStatus,
      verifyCmd: record.verifyCmd,
      setupHookCmd: record.setupHookCmd,
      teardownHookCmd: record.teardownHookCmd,
      memoryVersion: record.memoryVersion,
      stallCount: record.stallCount,
      costSpentUsd: record.costSpentUsd,
      costBudgetUsd: record.costBudgetUsd,
      budgetLimitUsd: record.costBudgetUsd,
      status: record.status,
      archived: record.status === "archived",
      pinned: record.pinned,
      pinnedAt: record.pinnedAt,
      pendingDecisionsCount,
      subAgents,
      activeMeetingId: null,
      nextCardSeq: record.nextCardSeq,
      nextReleaseSeq: record.nextReleaseSeq,
      releaseChannels: record.releaseChannels,
      ...(this.releaseSyncProvider
        ? (() => {
            const sync = this.releaseSyncProvider!(record);
            return {
              releaseProfiles: resolveMergedProjectReleaseProfiles(record, this.repos.releaseChannels),
              ...(sync ? { releaseSync: sync } : {}),
            };
          })()
        : {
            releaseProfiles: resolveMergedProjectReleaseProfiles(record, this.repos.releaseChannels),
          }),
      hasPortablePackager: Boolean(
        record.rootPath && existsSync(join(record.rootPath, "scripts", "package-portable.ps1")),
      ),
      isGitRepo: Boolean(
        record.rootPath && existsSync(join(record.rootPath, ".git")),
      ),
      enabledRoles: record.enabledRoles,
      roleOverrides: record.roleOverrides,
      activeTeamId: record.activeTeamId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  public toProjectDetail(record: ProjectRecord): ProjectDetailDTO {
    const summary = this.toProjectSummary(record, { includeHistoricalSubAgents: true });
    const activePlan = this.repos.plans.getActivePlan(record.id);
    const planSteps = activePlan ? this.repos.plans.getStepsByPlan(activePlan.id) : [];
    const activeMeeting = null;
    const arenas = this.repos.arenas.listByProject(record.id);
    const pendingDecisions = this.repos.decisions.listPending(record.id);

    return {
      ...summary,
      activePlan,
      planSteps,
      activeMeeting,
      arenas,
      pendingDecisions,
    };
  }

  private ensureProjectLogo(record: ProjectRecord): ProjectRecord {
    if (record.logoPath && record.logoPath.trim().length > 0) {
      return record;
    }
    if (!record.rootPath || !existsSync(record.rootPath)) {
      return record;
    }
    const detected = detectProjectLogo(record.rootPath);
    if (!detected) {
      return record;
    }
    return this.repos.projects.update(record.id, { logoPath: detected }) ?? {
      ...record,
      logoPath: detected,
    };
  }

  public backfillMissingLogos(options?: {
    includeArchived?: boolean;
    emitEvents?: boolean;
  }): ProjectRecord[] {
    const projects = this.repos.projects.list(options?.includeArchived ?? true);
    const updated: ProjectRecord[] = [];
    for (const proj of projects) {
      if (proj.logoPath && proj.logoPath.trim().length > 0) continue;
      const hydrated = this.ensureProjectLogo(proj);
      if (hydrated.logoPath && hydrated.logoPath !== proj.logoPath) {
        updated.push(hydrated);
        if (options?.emitEvents) {
          this.journal.append({
            type: "project.updated",
            projectId: hydrated.id,
            payload: { project: this.toProjectSummary(hydrated) },
          });
        }
      }
    }
    return updated;
  }

  public listProjects(
    includeArchived = false,
    opts?: { includeHistoricalSubAgents?: boolean },
  ): ProjectSummaryDTO[] {
    return this.repos.projects
      .list(includeArchived)
      .map((p) => this.toProjectSummary(this.ensureProjectLogo(p), opts));
  }

  public getProject(projectId: string): ProjectDetailDTO {
    const rec = this.repos.projects.getById(projectId);
    if (!rec) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    return this.toProjectDetail(this.ensureProjectLogo(rec));
  }

  public async createProject(input: Parameters<ProjectService["createProjectWithGit"]>[0]): Promise<ProjectDetailDTO> {
    return (await this.createProjectWithGit(input)).project;
  }

  /**
   * Creates a project. Dev bots need git: an existing repository is used as-is; an empty / new folder
   * is safely initialized; a POPULATED non-git folder is never initialized silently — the project is
   * created and a decision card asks the user (sub-agent spawning fails fast until git exists).
   */
  public async createProjectWithGit(input: {
    name: string;
    slug?: string;
    rootPath?: string;
    botKind?: BotKind;
    groupId?: string | null;
    avatarId?: string | null;
    description?: string | null;
    systemPrompt?: string | null;
    permissionPolicy?: PermissionMode | null;
    modelConfig?: BotModelConfigDTO | null;
    orchestratorCli?: CliDriverId;
    color?: string;
    costBudgetUsd?: number;
    budgetLimitUsd?: number;
    verifyCmd?: string;
    setupHookCmd?: string;
    teardownHookCmd?: string;
    enabledRoles?: string[] | null;
    roleOverrides?: Record<string, ProjectRoleOverrideDTO | null> | null;
    activeTeamId?: string | null;
    releaseProfiles?: ReleaseProfileDTO[];
  }): Promise<{ project: ProjectDetailDTO; git: ProjectGitSetupReport }> {
    const botKind: BotKind = input.botKind ?? "dev";
    let git: ProjectGitSetupReport = { status: "not_applicable" };
    let pendingGit: { preview: GitInitPreview | null; note?: string } | null = null;
    const rawBaseSlug = slugify(input.slug?.trim() ? input.slug : input.name, "project");
    const slug = this.repos.projects.ensureUniqueSlug(normalizeProjectBaseSlug(rawBaseSlug));

    let absRoot: string;
    let defaultBranch = "main";
    if (botKind === "dev") {
      if (!input.rootPath || !input.rootPath.trim()) {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          "rootPath is required for botKind='dev' projects",
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
      absRoot = resolve(input.rootPath);
      const existing = this.repos.projects.getByRootPath(absRoot);
      if (existing) {
        throw new AnnaRpcError(
          "CONFLICT",
          `Project already registered at rootPath: ${absRoot}`,
          JSON_RPC_ERRORS.CONFLICT,
        );
      }
      const state = await inspectProjectGit(absRoot);
      if (state.state === "ready") {
        defaultBranch = state.defaultBranch;
        git = { status: "ready" };
      } else {
        let note: string | undefined;
        if ((state.state === "no_git" || state.state === "no_head") && state.folderEmpty) {
          const init = await safeInitProjectGit(absRoot);
          if (init.ok) {
            defaultBranch = init.defaultBranch;
            git = {
              status: "initialized",
              wroteGitignore: init.wroteGitignore,
              committedCount: init.committedCount,
              headCommit: init.headCommit,
            };
          } else {
            note = init.message;
          }
        }
        if (git.status === "not_applicable") {
          let preview: GitInitPreview | null = null;
          try {
            preview = await previewProjectGitInit(absRoot);
          } catch (err) {
            console.warn(`[annad] git init preview failed (${absRoot}):`, err);
          }
          pendingGit = { preview, ...(note ? { note } : {}) };
        }
      }
    } else {
      // 'ops' and 'daily' bots do NOT force git init and allow optional rootPath.
      // New pathless projects default to `~/.anna/workspaces/projects/<slug>` while
      // legacy `~/.anna/workspaces/captains` directories remain untouched.
      absRoot = input.rootPath?.trim()
        ? resolve(input.rootPath)
        : resolve(join(this.paths.projectsSandboxDir, slug));
      mkdirSync(absRoot, { recursive: true });
      const existing = this.repos.projects.getByRootPath(absRoot);
      if (existing) {
        throw new AnnaRpcError(
          "CONFLICT",
          `Project already registered at rootPath: ${absRoot}`,
          JSON_RPC_ERRORS.CONFLICT,
        );
      }
    }

    const candidateGroupId = input.groupId && input.groupId.trim() ? input.groupId.trim() : null;
    const resolvedGroupId =
      candidateGroupId && this.repos.botGroups.getById(candidateGroupId)
        ? candidateGroupId
        : null;

    const logoPath = detectProjectLogo(absRoot);
    // Auto-detect & generate `.anna/releases.json` for new dev projects when absent (never overwrites existing).
    if (botKind === "dev" && (!input.releaseProfiles || input.releaseProfiles.length === 0)) {
      try {
        ensureProjectReleasesManifest(absRoot);
      } catch {
        // Non-fatal: never block project creation if workspace is read-only
      }
    }
    const usedColors = this.repos.projects.getActiveColors();
    const color = pickProjectColor(usedColors, input.color);
    const settings = this.repos.settings.get();
    const cli = input.orchestratorCli ?? input.modelConfig?.cli ?? input.modelConfig?.provider ?? settings.defaultCliDriver;

    const created = this.sqlite.transaction(() => {
      let resolvedActiveTeamId: string | null = null;
      let resolvedEnabledRoles = input.enabledRoles;
      if (input.activeTeamId && input.activeTeamId.trim()) {
        const team = this.repos.agentProfiles.getTeam(input.activeTeamId.trim());
        if (!team) {
          throw new AnnaRpcError(
            "NOT_FOUND",
            `Team template not found: ${input.activeTeamId}`,
            JSON_RPC_ERRORS.NOT_FOUND,
          );
        }
        resolvedActiveTeamId = team.id;
        if (resolvedEnabledRoles === undefined) {
          const allRoles = this.repos.roleProfiles.list();
          const teamRoleIds: string[] = [];
          for (const member of team.members) {
            const needle = member.profileId.trim().toLowerCase();
            const aliased = resolveRoleIdAlias(member.profileId).toLowerCase();
            const matched = allRoles.find(
              (r) =>
                r.id.toLowerCase() === needle ||
                r.code.toLowerCase() === needle ||
                r.id.toLowerCase() === aliased,
            );
            const canonical = matched ? matched.id : member.profileId.trim();
            if (canonical && !teamRoleIds.includes(canonical)) {
              teamRoleIds.push(canonical);
            }
          }
          resolvedEnabledRoles = teamRoleIds;
        }
      }
      const proj = this.repos.projects.create({
        name: input.name,
        slug,
        rootPath: absRoot,
        defaultBranch,
        integrationBranch: defaultBranch,
        botKind,
        groupId: resolvedGroupId,
        avatarId: input.avatarId ?? null,
        description: input.description ?? null,
        systemPrompt: input.systemPrompt ?? null,
        permissionPolicy: input.permissionPolicy ?? null,
        modelConfig: input.modelConfig ?? null,
        color,
        logoPath,
        orchestratorCli: cli,
        verifyCmd: input.verifyCmd ?? null,
        setupHookCmd: input.setupHookCmd ?? null,
        teardownHookCmd: input.teardownHookCmd ?? null,
        costBudgetUsd: input.budgetLimitUsd ?? input.costBudgetUsd ?? 0,
        enabledRoles: resolvedEnabledRoles,
        roleOverrides: input.roleOverrides,
        activeTeamId: resolvedActiveTeamId,
        releaseProfiles: input.releaseProfiles,
      });

      // Inherit active global_memory redlines & preferences into project_memory v1
      const globalItems = this.repos.memory.listGlobalActive();
      for (const gm of globalItems) {
        if (gm.category === "redline" || gm.category === "preference") {
          this.repos.memory.addProject({
            projectId: proj.id,
            versionAdded: 1,
            category: gm.category,
            title: "继承自 ANNA 全局记忆",
            content: gm.content,
            decidedBy: "ANNA 全局主控",
          });
        }
      }

      const summary = this.toProjectSummary(proj);
      this.journal.append({
        type: "project.created",
        projectId: proj.id,
        payload: { project: summary },
      });
      return proj;
    });

    if (pendingGit) {
      let decisionId: string | null = null;
      try {
        decisionId = (await this.gitInitDecisionRequester?.(created.id, pendingGit)) ?? null;
      } catch (err) {
        console.warn(`[annad] git init decision card failed (${created.name}):`, err);
      }
      git = {
        status: "pending_decision",
        decisionId,
        candidateCount: pendingGit.preview?.count ?? null,
        message:
          "此目录不是 Git 仓库（或尚无提交），ANNA 不会静默初始化：已发起决策卡等待拍板。初始化前无法派发 Worktree 子代理，ANNA 仍可直接只读分析。",
      };
    }

    return { project: this.toProjectDetail(created), git };
  }

  public updateProject(input: {
    projectId: string;
    name?: string;
    rootPath?: string;
    botKind?: BotKind;
    groupId?: string | null;
    avatarId?: string | null;
    description?: string | null;
    systemPrompt?: string | null;
    permissionPolicy?: PermissionMode | null;
    modelConfig?: BotModelConfigDTO | null;
    color?: string;
    logoPath?: string | null;
    orchestratorCli?: CliDriverId;
    costBudgetUsd?: number;
    budgetLimitUsd?: number;
    verifyCmd?: string | null;
    setupHookCmd?: string | null;
    teardownHookCmd?: string | null;
    pinned?: boolean;
    pinnedAt?: number | null;
    sortOrder?: number;
    enabledRoles?: string[] | null;
    roleOverrides?: Record<string, ProjectRoleOverrideDTO | null> | null;
    activeTeamId?: string | null;
    releaseProfiles?: ReleaseProfileDTO[];
  }): ProjectDetailDTO {
    const updated = this.sqlite.transaction(() => {
      const current = this.repos.projects.getById(input.projectId);
      if (!current) {
        throw new AnnaRpcError("NOT_FOUND", `Project not found: ${input.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      const trimmedRoot = typeof input.rootPath === "string" ? input.rootPath.trim() : undefined;
      const nextRootPath = trimmedRoot ? resolve(trimmedRoot) : undefined;
      if (nextRootPath && nextRootPath.toLowerCase() !== current.rootPath.toLowerCase()) {
        const conflict = this.repos.projects.getByRootPath(nextRootPath);
        if (conflict && conflict.id !== input.projectId) {
          throw new AnnaRpcError(
            "CONFLICT",
            `工作目录已被项目「${conflict.name}」占用：${nextRootPath}`,
            JSON_RPC_ERRORS.CONFLICT,
          );
        }
      }
      let nextEnabledRoles = input.enabledRoles;
      let nextActiveTeamId = input.activeTeamId;
      if (input.activeTeamId !== undefined) {
        if (input.activeTeamId === null || !input.activeTeamId.trim()) {
          nextActiveTeamId = null;
          if (nextEnabledRoles === undefined) {
            nextEnabledRoles = null;
          }
        } else {
          const team = this.repos.agentProfiles.getTeam(input.activeTeamId.trim());
          if (!team) {
            throw new AnnaRpcError(
              "NOT_FOUND",
              `Team template not found: ${input.activeTeamId}`,
              JSON_RPC_ERRORS.NOT_FOUND,
            );
          }
          nextActiveTeamId = team.id;
          if (nextEnabledRoles === undefined) {
            const allRoles = this.repos.roleProfiles.list();
            const teamRoleIds: string[] = [];
            for (const member of team.members) {
              const needle = member.profileId.trim().toLowerCase();
              const aliased = resolveRoleIdAlias(member.profileId).toLowerCase();
              const matched = allRoles.find(
                (r) =>
                  r.id.toLowerCase() === needle ||
                  r.code.toLowerCase() === needle ||
                  r.id.toLowerCase() === aliased,
              );
              const canonical = matched ? matched.id : member.profileId.trim();
              if (canonical && !teamRoleIds.includes(canonical)) {
                teamRoleIds.push(canonical);
              }
            }
            nextEnabledRoles = teamRoleIds;
          }
        }
      }
      const rec = this.repos.projects.update(input.projectId, {
        name: input.name,
        rootPath: nextRootPath,
        botKind: input.botKind,
        groupId:
          input.groupId !== undefined
            ? input.groupId && input.groupId.trim()
              ? input.groupId.trim()
              : null
            : undefined,
        avatarId: input.avatarId,
        description: input.description,
        systemPrompt: input.systemPrompt,
        permissionPolicy: input.permissionPolicy,
        modelConfig: input.modelConfig,
        color: input.color,
        logoPath: input.logoPath,
        orchestratorCli: input.orchestratorCli,
        costBudgetUsd: input.budgetLimitUsd ?? input.costBudgetUsd,
        verifyCmd: input.verifyCmd,
        setupHookCmd: input.setupHookCmd,
        teardownHookCmd: input.teardownHookCmd,
        pinned: input.pinned,
        pinnedAt: input.pinnedAt,
        sortOrder: input.sortOrder,
        enabledRoles: nextEnabledRoles,
        roleOverrides: input.roleOverrides,
        activeTeamId: nextActiveTeamId,
        releaseProfiles: input.releaseProfiles,
      });
      if (!rec) {
        throw new AnnaRpcError("NOT_FOUND", `Project not found: ${input.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      const summary = this.toProjectSummary(rec);
      this.journal.append({
        type: "project.updated",
        projectId: rec.id,
        payload: { project: summary },
      });
      return rec;
    });
    return this.toProjectDetail(updated);
  }

  public restoreProject(projectId: string): ProjectDetailDTO {
    const rec = this.sqlite.transaction(() => {
      const updated = this.repos.projects.update(projectId, { status: "active" });
      if (!updated) {
        throw new AnnaRpcError("NOT_FOUND", `Project not found: ${projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      this.journal.append({
        type: "project.updated",
        projectId: updated.id,
        payload: { project: this.toProjectSummary(updated) },
      });
      return updated;
    });
    return this.toProjectDetail(rec);
  }

  public deleteProject(projectId: string): { deleted: true; projectId: string } {
    if (projectId === "anna") {
      throw new AnnaRpcError("CONFLICT", "Global ANNA cannot be deleted", JSON_RPC_ERRORS.CONFLICT);
    }
    const ok = this.repos.projects.delete(projectId);
    if (!ok) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    this.journal.append({
      type: "project.deleted",
      projectId,
      payload: { projectId },
    });
    return { deleted: true, projectId };
  }

  public getProjectMemoryPanel(projectId: string): ProjectMemoryPanelDTO {
    const project = this.repos.projects.getById(projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const items = this.repos.memory.listProjectActive(projectId);
    const activePlan = this.repos.plans.getActivePlan(projectId);
    const planSteps = activePlan ? this.repos.plans.getStepsByPlan(activePlan.id) : [];
    const subAgents = this.repos.subAgents
      .list({ projectId })
      .filter((a) => !["archived", "discarded"].includes(a.status));

    const totalChars = items.reduce((acc, it) => acc + (it.title?.length ?? 0) + it.content.length, 0);
    const estimatedTokens = Math.max(1, Math.ceil(totalChars / 3.5));

    return {
      projectId,
      version: project.memoryVersion,
      estimatedTokens,
      stallCount: project.stallCount,
      activePlan,
      planSteps,
      preferences: items.filter((i) => i.category === "preference"),
      redlines: items.filter((i) => i.category === "redline"),
      decisions: items.filter((i) => i.category === "decision"),
      verifiedFacts: items.filter((i) => i.category === "verified_fact"),
      fenceMatrix: subAgents.map((a) => ({
        subAgentId: a.id,
        code: a.code,
        allowedPaths: a.allowedPaths,
        scopeViolations: a.scopeViolations,
      })),
    };
  }
}
