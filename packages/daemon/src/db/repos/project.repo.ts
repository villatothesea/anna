import {
  formatReleaseCode,
  formatTaskCardCode,
  sanitizeProjectRoleOverrides,
  sanitizeReleaseProfiles,
  type BotKind,
  type BotModelConfigDTO,
  type CliDriverId,
  type OrchestratorStatus,
  type PermissionMode,
  type ProjectRoleOverrideDTO,
  type ProjectStatus,
  type ReleaseProfileDTO,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  rootPath: string;
  defaultBranch: string;
  integrationBranch: string;
  botKind: BotKind;
  groupId: string | null;
  sortOrder: number;
  avatarId: string | null;
  description: string | null;
  systemPrompt: string | null;
  permissionPolicy: PermissionMode | null;
  modelConfig: BotModelConfigDTO | null;
  color: string;
  logoPath: string | null;
  orchestratorCli: CliDriverId;
  orchestratorExternalSid: string | null;
  /** CLI that produced `orchestratorExternalSid` (null = legacy row → assume `orchestratorCli`). */
  orchestratorExternalSidCli?: CliDriverId | null;
  orchestratorStatus: OrchestratorStatus;
  verifyCmd: string | null;
  setupHookCmd: string | null;
  teardownHookCmd: string | null;
  copyUntracked: string[];
  memoryVersion: number;
  stallCount: number;
  costSpentUsd: number;
  costBudgetUsd: number;
  nextPortIndex: number;
  nextCardSeq: number;
  nextReleaseSeq: number;
  releaseChannels: string[];
  releaseProfiles: ReleaseProfileDTO[];
  enabledRoles: string[] | null;
  roleOverrides: Record<string, ProjectRoleOverrideDTO>;
  activeTeamId: string | null;
  annaYamlApprovedSha256?: string | null;
  status: ProjectStatus;
  pinned: boolean;
  pinnedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

interface ProjectRow {
  id: string;
  name: string;
  slug: string;
  root_path: string;
  default_branch: string;
  integration_branch: string;
  bot_kind: BotKind;
  group_id: string | null;
  sort_order?: number;
  avatar_id: string | null;
  description: string | null;
  system_prompt: string | null;
  permission_policy: PermissionMode | null;
  model_config_json: string | null;
  color: string;
  logo_path: string | null;
  orchestrator_cli: CliDriverId;
  orchestrator_external_sid: string | null;
  orchestrator_external_sid_cli: CliDriverId | null;
  orchestrator_status: OrchestratorStatus;
  verify_cmd: string | null;
  setup_hook_cmd: string | null;
  teardown_hook_cmd: string | null;
  copy_untracked_json: string;
  memory_version: number;
  stall_count: number;
  cost_spent_usd: number;
  cost_budget_usd: number;
  next_port_index: number;
  next_card_seq?: number;
  next_release_seq?: number;
  release_channels_json?: string | null;
  release_profiles_json?: string | null;
  enabled_roles_json?: string | null;
  role_overrides_json?: string | null;
  active_team_id?: string | null;
  anna_yaml_approved_sha256?: string | null;
  status: ProjectStatus;
  pinned_at: number | null;
  created_at: number;
  updated_at: number;
}

export class ProjectRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: ProjectRow): ProjectRecord {
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      rootPath: row.root_path,
      defaultBranch: row.default_branch,
      integrationBranch: row.integration_branch,
      botKind: row.bot_kind ?? "dev",
      groupId: row.group_id ?? null,
      sortOrder: typeof row.sort_order === "number" ? row.sort_order : 0,
      avatarId: row.avatar_id ?? null,
      description: row.description ?? null,
      systemPrompt: row.system_prompt ?? null,
      permissionPolicy: row.permission_policy ?? null,
      modelConfig: row.model_config_json
        ? safeJsonParse<BotModelConfigDTO>(row.model_config_json, {})
        : null,
      color: row.color,
      logoPath: row.logo_path,
      orchestratorCli: row.orchestrator_cli,
      orchestratorExternalSid: row.orchestrator_external_sid,
      orchestratorExternalSidCli: row.orchestrator_external_sid_cli ?? null,
      orchestratorStatus: row.orchestrator_status,
      verifyCmd: row.verify_cmd,
      setupHookCmd: row.setup_hook_cmd,
      teardownHookCmd: row.teardown_hook_cmd,
      copyUntracked: safeJsonParse<string[]>(row.copy_untracked_json, [
        ".env",
        ".env.local",
        ".dev.vars",
      ]),
      memoryVersion: row.memory_version,
      stallCount: row.stall_count,
      costSpentUsd: row.cost_spent_usd,
      costBudgetUsd: row.cost_budget_usd,
      nextPortIndex: row.next_port_index,
      nextCardSeq: typeof row.next_card_seq === "number" && row.next_card_seq >= 1 ? row.next_card_seq : 1,
      nextReleaseSeq:
        typeof row.next_release_seq === "number" && row.next_release_seq >= 1 ? row.next_release_seq : 1,
      releaseChannels: row.release_channels_json
        ? safeJsonParse<string[]>(row.release_channels_json, []).filter(
            (x): x is string => typeof x === "string" && x.trim().length > 0,
          )
        : [],
      releaseProfiles: row.release_profiles_json
        ? sanitizeReleaseProfiles(safeJsonParse<unknown>(row.release_profiles_json, []))
        : [],
      enabledRoles:
        row.enabled_roles_json === null || row.enabled_roles_json === undefined
          ? null
          : safeJsonParse<unknown>(row.enabled_roles_json, null) instanceof Array
            ? (safeJsonParse<unknown[]>(row.enabled_roles_json, []) as unknown[])
                .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
                .map((x) => x.trim())
            : null,
      roleOverrides: row.role_overrides_json
        ? sanitizeProjectRoleOverrides(safeJsonParse<unknown>(row.role_overrides_json, {}))
        : {},
      activeTeamId: row.active_team_id?.trim() ? row.active_team_id.trim() : null,
      annaYamlApprovedSha256: row.anna_yaml_approved_sha256 ?? null,
      status: row.status,
      pinned: row.pinned_at != null,
      pinnedAt: row.pinned_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public list(includeArchived = false): ProjectRecord[] {
    const orderBy =
      "ORDER BY CASE WHEN pinned_at IS NOT NULL THEN 0 ELSE 1 END ASC, pinned_at DESC, sort_order ASC, created_at ASC";
    const sql = includeArchived
      ? `SELECT * FROM projects ${orderBy}`
      : `SELECT * FROM projects WHERE status = 'active' ${orderBy}`;
    const rows = this.sqlite.db.query(sql).all() as ProjectRow[];
    return rows.map((r) => this.map(r));
  }

  public getById(id: string): ProjectRecord | null {
    const row = this.sqlite.db
      .query("SELECT * FROM projects WHERE id = ?")
      .get(id) as ProjectRow | null;
    return row ? this.map(row) : null;
  }

  public getByIdOrName(idOrName: string): ProjectRecord | null {
    const row = this.sqlite.db
      .query(
        "SELECT * FROM projects WHERE id = ? OR LOWER(name) = LOWER(?) OR LOWER(slug) = LOWER(?) LIMIT 1",
      )
      .get(idOrName, idOrName, idOrName) as ProjectRow | null;
    return row ? this.map(row) : null;
  }

  public getByRootPath(rootPath: string): ProjectRecord | null {
    const row = this.sqlite.db
      .query("SELECT * FROM projects WHERE LOWER(root_path) = LOWER(?)")
      .get(rootPath) as ProjectRow | null;
    return row ? this.map(row) : null;
  }

  public getActiveColors(): string[] {
    const rows = this.sqlite.db
      .query("SELECT color FROM projects WHERE status = 'active' ORDER BY created_at ASC")
      .all() as Array<{ color: string }>;
    return rows.map((r) => r.color);
  }

  public ensureUniqueSlug(baseSlug: string): string {
    const normalized = baseSlug.trim().toLowerCase();
    const effectiveBase = normalized === "anna" ? "project-anna" : normalized || "project";
    let candidate = effectiveBase;
    let suffix = 1;
    while (
      candidate === "anna" ||
      this.sqlite.db.query("SELECT 1 FROM projects WHERE LOWER(slug) = LOWER(?)").get(candidate)
    ) {
      suffix++;
      candidate = `${effectiveBase}-${suffix}`;
    }
    return candidate;
  }

  public create(input: {
    name: string;
    slug: string;
    rootPath: string;
    defaultBranch: string;
    integrationBranch: string;
    botKind?: BotKind;
    groupId?: string | null;
    avatarId?: string | null;
    description?: string | null;
    systemPrompt?: string | null;
    permissionPolicy?: PermissionMode | null;
    modelConfig?: BotModelConfigDTO | null;
    color: string;
    logoPath: string | null;
    orchestratorCli: CliDriverId;
    verifyCmd?: string | null;
    setupHookCmd?: string | null;
    teardownHookCmd?: string | null;
    costBudgetUsd?: number;
    enabledRoles?: string[] | null;
    roleOverrides?: Record<string, ProjectRoleOverrideDTO | null> | null;
    activeTeamId?: string | null;
    releaseProfiles?: ReleaseProfileDTO[];
  }): ProjectRecord {
    const now = Date.now();
    const id = uuidv7("proj");
    const maxSortRow = this.sqlite.db
      .query("SELECT COALESCE(MAX(sort_order), 0) as m FROM projects")
      .get() as { m: number };
    const initialSortOrder = maxSortRow.m > 0 ? maxSortRow.m + 1 : 0;
    const enabledRolesJson =
      input.enabledRoles === undefined || input.enabledRoles === null
        ? null
        : JSON.stringify(
            Array.from(new Set(input.enabledRoles.map((x) => x.trim()).filter(Boolean))),
          );
    const roleOverridesJson = JSON.stringify(
      input.roleOverrides ? sanitizeProjectRoleOverrides(input.roleOverrides) : {},
    );
    const releaseProfilesJson = JSON.stringify(
      input.releaseProfiles ? sanitizeReleaseProfiles(input.releaseProfiles) : [],
    );
    this.sqlite.db
      .query(
        `INSERT INTO projects (
           id, name, slug, root_path, default_branch, integration_branch,
           bot_kind, group_id, sort_order, avatar_id, description, system_prompt, permission_policy, model_config_json,
           color, logo_path, orchestrator_cli, verify_cmd, setup_hook_cmd,
           teardown_hook_cmd, cost_budget_usd, enabled_roles_json, role_overrides_json, active_team_id, release_profiles_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.slug,
        input.rootPath,
        input.defaultBranch,
        input.integrationBranch,
        input.botKind ?? "dev",
        input.groupId && input.groupId.trim() ? input.groupId.trim() : null,
        initialSortOrder,
        input.avatarId ?? null,
        input.description ?? null,
        input.systemPrompt ?? null,
        input.permissionPolicy ?? null,
        input.modelConfig ? JSON.stringify(input.modelConfig) : null,
        input.color,
        input.logoPath,
        input.orchestratorCli,
        input.verifyCmd ?? null,
        input.setupHookCmd ?? null,
        input.teardownHookCmd ?? null,
        input.costBudgetUsd ?? 0,
        enabledRolesJson,
        roleOverridesJson,
        input.activeTeamId?.trim() ? input.activeTeamId.trim() : null,
        releaseProfilesJson,
        now,
        now,
      );
    return this.getById(id)!;
  }

  public update(
    projectId: string,
    patch: {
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
      orchestratorExternalSid?: string | null;
      /** CLI that produced `orchestratorExternalSid` (only read together with it). */
      orchestratorExternalSidCli?: CliDriverId | null;
      orchestratorStatus?: OrchestratorStatus;
      verifyCmd?: string | null;
      setupHookCmd?: string | null;
      teardownHookCmd?: string | null;
      costBudgetUsd?: number;
      stallCount?: number;
      status?: ProjectStatus;
      pinned?: boolean;
      pinnedAt?: number | null;
      sortOrder?: number;
      enabledRoles?: string[] | null;
      roleOverrides?: Record<string, ProjectRoleOverrideDTO | null> | null;
      activeTeamId?: string | null;
      releaseProfiles?: ReleaseProfileDTO[];
    },
  ): ProjectRecord | null {
    const current = this.getById(projectId);
    if (!current) return null;

    const now = Date.now();
    let nextPinnedAt: number | null = current.pinnedAt;
    if (patch.pinnedAt !== undefined) {
      nextPinnedAt = patch.pinnedAt;
    } else if (patch.pinned === true) {
      nextPinnedAt = current.pinnedAt ?? now;
    } else if (patch.pinned === false) {
      nextPinnedAt = null;
    }

    const cliChanged =
      patch.orchestratorCli !== undefined &&
      patch.orchestratorCli !== current.orchestratorCli;

    const nextEnabledRolesJson =
      patch.enabledRoles === undefined
        ? current.enabledRoles === null
          ? null
          : JSON.stringify(current.enabledRoles)
        : patch.enabledRoles === null
          ? null
          : JSON.stringify(
              Array.from(new Set(patch.enabledRoles.map((x) => x.trim()).filter(Boolean))),
            );

    let nextRoleOverrides = current.roleOverrides;
    if (patch.roleOverrides !== undefined) {
      if (patch.roleOverrides === null) {
        nextRoleOverrides = {};
      } else {
        const merged: Record<string, ProjectRoleOverrideDTO> = { ...current.roleOverrides };
        for (const [k, v] of Object.entries(patch.roleOverrides)) {
          const key = k.trim();
          if (!key) continue;
          if (v === null) {
            delete merged[key];
          } else {
            const sanitized = sanitizeProjectRoleOverrides({ [key]: v });
            if (sanitized[key]) {
              merged[key] = sanitized[key];
            } else {
              delete merged[key];
            }
          }
        }
        nextRoleOverrides = merged;
      }
    }

    const nextReleaseProfilesJson =
      patch.releaseProfiles !== undefined
        ? JSON.stringify(sanitizeReleaseProfiles(patch.releaseProfiles))
        : JSON.stringify(current.releaseProfiles);

    this.sqlite.db
      .query(
        `UPDATE projects SET
           name = ?,
           root_path = ?,
           bot_kind = ?,
           group_id = ?,
           avatar_id = ?,
           description = ?,
           system_prompt = ?,
           permission_policy = ?,
           model_config_json = ?,
           color = ?,
           logo_path = ?,
           orchestrator_cli = ?,
           orchestrator_external_sid = ?,
           orchestrator_external_sid_cli = ?,
           orchestrator_status = ?,
           verify_cmd = ?,
           setup_hook_cmd = ?,
           teardown_hook_cmd = ?,
           cost_budget_usd = ?,
           stall_count = ?,
           status = ?,
           pinned_at = ?,
           sort_order = ?,
           enabled_roles_json = ?,
           role_overrides_json = ?,
           active_team_id = ?,
           release_profiles_json = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? current.name,
        patch.rootPath ?? current.rootPath,
        patch.botKind ?? current.botKind,
        patch.groupId !== undefined
          ? patch.groupId && patch.groupId.trim()
            ? patch.groupId.trim()
            : null
          : current.groupId,
        patch.avatarId !== undefined ? patch.avatarId : current.avatarId,
        patch.description !== undefined ? patch.description : current.description,
        patch.systemPrompt !== undefined ? patch.systemPrompt : current.systemPrompt,
        patch.permissionPolicy !== undefined ? patch.permissionPolicy : current.permissionPolicy,
        patch.modelConfig !== undefined
          ? patch.modelConfig
            ? JSON.stringify(patch.modelConfig)
            : null
          : current.modelConfig
            ? JSON.stringify(current.modelConfig)
            : null,
        patch.color ?? current.color,
        patch.logoPath !== undefined ? patch.logoPath : current.logoPath,
        patch.orchestratorCli ?? current.orchestratorCli,
        // A CLI switch keeps the sid + its producing CLI: the next turn detects the mismatch, never
        // hands the foreign sid to the new CLI, and bridges continuity with the recent-conversation handoff.
        patch.orchestratorExternalSid !== undefined ? patch.orchestratorExternalSid : current.orchestratorExternalSid,
        patch.orchestratorExternalSid !== undefined
          ? patch.orchestratorExternalSid
            ? (patch.orchestratorExternalSidCli ?? null)
            : null
          : cliChanged && current.orchestratorExternalSid
            ? (current.orchestratorExternalSidCli ?? current.orchestratorCli)
            : (current.orchestratorExternalSidCli ?? null),
        patch.orchestratorStatus ?? current.orchestratorStatus,
        patch.verifyCmd !== undefined ? patch.verifyCmd : current.verifyCmd,
        patch.setupHookCmd !== undefined ? patch.setupHookCmd : current.setupHookCmd,
        patch.teardownHookCmd !== undefined
          ? patch.teardownHookCmd
          : current.teardownHookCmd,
        patch.costBudgetUsd ?? current.costBudgetUsd,
        patch.stallCount ?? current.stallCount,
        patch.status ?? current.status,
        nextPinnedAt,
        patch.sortOrder !== undefined ? patch.sortOrder : current.sortOrder,
        nextEnabledRolesJson,
        JSON.stringify(nextRoleOverrides),
        patch.activeTeamId !== undefined
          ? patch.activeTeamId?.trim() || null
          : current.activeTeamId,
        nextReleaseProfilesJson,
        now,
        projectId,
      );
    return this.getById(projectId);
  }

  /** Branches of a project whose git repository was initialized after creation. */
  public setBranches(projectId: string, defaultBranch: string, integrationBranch: string): ProjectRecord | null {
    this.sqlite.db
      .query("UPDATE projects SET default_branch = ?, integration_branch = ?, updated_at = ? WHERE id = ?")
      .run(defaultBranch, integrationBranch, Date.now(), projectId);
    return this.getById(projectId);
  }

  public setReleaseChannels(projectId: string, channels: string[]): ProjectRecord | null {
    const cleaned = Array.from(
      new Set(channels.map((c) => c.trim().toLowerCase()).filter(Boolean)),
    );
    this.sqlite.db
      .query("UPDATE projects SET release_channels_json = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(cleaned), Date.now(), projectId);
    return this.getById(projectId);
  }

  public setReleaseProfiles(
    projectId: string,
    profiles: ReleaseProfileDTO[],
  ): ProjectRecord | null {
    const cleaned = sanitizeReleaseProfiles(profiles);
    this.sqlite.db
      .query("UPDATE projects SET release_profiles_json = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(cleaned), Date.now(), projectId);
    return this.getById(projectId);
  }

  public updateReleaseProfileWatermark(
    projectId: string,
    profileId: string,
    commitSha: string,
    fallbackProfile?: ReleaseProfileDTO | null,
  ): ProjectRecord | null {
    const cur = this.getById(projectId);
    if (!cur || !profileId.trim() || !commitSha.trim()) return cur;
    const needle = profileId.trim().toLowerCase();
    let changed = false;
    const next = cur.releaseProfiles.map((p) => {
      if (p.id.toLowerCase() !== needle) return p;
      changed = true;
      return { ...p, lastReleaseCommit: commitSha.trim() };
    });
    if (!changed) {
      if (fallbackProfile) {
        next.push({ ...fallbackProfile, lastReleaseCommit: commitSha.trim() });
      } else {
        return cur;
      }
    }
    return this.setReleaseProfiles(projectId, next);
  }

  /** Atomically allocates the next monotonic `C-xxx` sequence number for a project. */
  public allocateCardSeq(projectId: string): { seq: number; code: string } {
    return this.sqlite.transaction(() => {
      const row = this.sqlite.db
        .query("SELECT next_card_seq FROM projects WHERE id = ?")
        .get(projectId) as { next_card_seq?: number } | null;
      const maxRow = this.sqlite.db
        .query("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM task_cards WHERE project_id = ?")
        .get(projectId) as { max_seq?: number } | null;
      const seq = Math.max(Number(row?.next_card_seq ?? 1), Number(maxRow?.max_seq ?? 0) + 1);
      const code = formatTaskCardCode(seq);
      this.sqlite.db
        .query("UPDATE projects SET next_card_seq = ?, updated_at = ? WHERE id = ?")
        .run(seq + 1, Date.now(), projectId);
      return { seq, code };
    });
  }

  /** Atomically allocates the next monotonic `R-xxx` sequence number for a project. */
  public allocateReleaseSeq(projectId: string): { seq: number; code: string } {
    return this.sqlite.transaction(() => {
      const row = this.sqlite.db
        .query("SELECT next_release_seq FROM projects WHERE id = ?")
        .get(projectId) as { next_release_seq?: number } | null;
      const maxRow = this.sqlite.db
        .query("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM releases WHERE project_id = ?")
        .get(projectId) as { max_seq?: number } | null;
      const seq = Math.max(Number(row?.next_release_seq ?? 1), Number(maxRow?.max_seq ?? 0) + 1);
      const code = formatReleaseCode(seq);
      this.sqlite.db
        .query("UPDATE projects SET next_release_seq = ?, updated_at = ? WHERE id = ?")
        .run(seq + 1, Date.now(), projectId);
      return { seq, code };
    });
  }

  public delete(projectId: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM projects WHERE id = ?").run(projectId);
    return res.changes > 0;
  }

  public migrateGroup(fromGroupId: string, toGroupId: string | null): string[] {
    const normalizedTarget = toGroupId && toGroupId.trim() ? toGroupId.trim() : null;
    const affected = this.sqlite.db
      .query("SELECT id FROM projects WHERE group_id = ?")
      .all(fromGroupId) as Array<{ id: string }>;
    this.sqlite.db
      .query("UPDATE projects SET group_id = ?, updated_at = ? WHERE group_id = ?")
      .run(normalizedTarget, Date.now(), fromGroupId);
    return affected.map((r) => r.id);
  }

  public reorder(
    items: Array<{ projectId: string; groupId?: string | null; sortOrder: number }>,
  ): ProjectRecord[] {
    const now = Date.now();
    const updatedIds: string[] = [];
    this.sqlite.transaction(() => {
      for (const item of items) {
        const current = this.getById(item.projectId);
        if (!current) continue;
        const nextGroupId =
          item.groupId !== undefined
            ? item.groupId && item.groupId.trim()
              ? item.groupId.trim()
              : null
            : current.groupId;
        this.sqlite.db
          .query("UPDATE projects SET group_id = ?, sort_order = ?, updated_at = ? WHERE id = ?")
          .run(nextGroupId, item.sortOrder, now, item.projectId);
        updatedIds.push(item.projectId);
      }
    });
    return updatedIds
      .map((id) => this.getById(id))
      .filter((r): r is ProjectRecord => r !== null);
  }

  public incrementMemoryVersion(projectId: string): number {
    this.sqlite.db
      .query(
        "UPDATE projects SET memory_version = memory_version + 1, updated_at = ? WHERE id = ?",
      )
      .run(Date.now(), projectId);
    return this.getById(projectId)?.memoryVersion ?? 1;
  }

  public allocatePortOffset(projectId: string): number {
    const row = this.sqlite.db
      .query("SELECT next_port_index FROM projects WHERE id = ?")
      .get(projectId) as { next_port_index: number } | null;
    if (!row) throw new Error(`Project not found: ${projectId}`);
    const idx = row.next_port_index;
    this.sqlite.db
      .query(
        "UPDATE projects SET next_port_index = next_port_index + 1, updated_at = ? WHERE id = ?",
      )
      .run(Date.now(), projectId);
    return idx * 100;
  }

  public addCost(projectId: string, deltaUsd: number): { projectCostUsd: number; totalCostUsd: number } {
    this.sqlite.db
      .query(
        "UPDATE projects SET cost_spent_usd = cost_spent_usd + ?, updated_at = ? WHERE id = ?",
      )
      .run(deltaUsd, Date.now(), projectId);
    const proj = this.getById(projectId);
    const total = this.getTotalCostUsd();
    return {
      projectCostUsd: proj?.costSpentUsd ?? 0,
      totalCostUsd: total,
    };
  }

  public setAnnaYamlApprovedSha256(projectId: string, sha256: string | null): void {
    this.sqlite.db
      .query("UPDATE projects SET anna_yaml_approved_sha256 = ?, updated_at = ? WHERE id = ?")
      .run(sha256, Date.now(), projectId);
  }

  public getTotalCostUsd(): number {
    const row = this.sqlite.db
      .query("SELECT COALESCE(SUM(cost_spent_usd), 0) as total FROM projects")
      .get() as { total: number };
    return row.total;
  }
}
