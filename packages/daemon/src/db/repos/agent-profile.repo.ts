import {
  BUILTIN_AGENT_PROFILES,
  LEGACY_BUILTIN_AGENT_PROFILE_NOTES,
  normalizeBotToolPolicy,
  normalizeIsolationMode,
  resolveRoleIdAlias,
  roleProfileToAgentProfileDTO,
  type AgentProfileDTO,
  type AgentProfileInput,
  type BotScopedMemoryEntryDTO,
  type BotToolPolicy,
  type CliDriverId,
  type ProjectTeamMemberDTO,
  type ProjectTeamTemplateDTO,
  type ProjectTeamTemplateInput,
  type RoleProfileDTO,
  type ThinkingLevel,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { assertSafeGlobalMemoryContent } from "../memory-security.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface AgentProfileRow {
  id: string;
  name: string;
  icon: string;
  color: string;
  provider: CliDriverId | null;
  model: string | null;
  thinking: ThinkingLevel | null;
  isolation_mode: string;
  bypass_orchestrator: number;
  tool_policy_json: string;
  skills_json: string;
  schedule_ids_json: string;
  notes: string;
  is_builtin: number;
  created_at: number;
  updated_at: number;
}

interface ProjectTeamTemplateRow {
  id: string;
  project_id: string | null;
  name: string;
  description: string;
  members_json: string;
  created_at: number;
  updated_at: number;
}

interface BotScopedMemoryRow {
  id: string;
  profile_id: string;
  project_id: string | null;
  content: string;
  created_at: number;
  updated_at: number;
}

function rowToProfile(row: AgentProfileRow): AgentProfileDTO {
  const rawPolicy = safeJsonParse<Partial<BotToolPolicy>>(row.tool_policy_json, {});
  return {
    id: row.id,
    name: row.name,
    icon: row.icon || "cpu",
    color: row.color || "#88C0D0",
    provider: row.provider ?? null,
    model: row.model ?? null,
    thinking: row.thinking ?? null,
    isolationMode: normalizeIsolationMode(row.isolation_mode),
    bypassOrchestrator: row.bypass_orchestrator === 1,
    toolPolicy: normalizeBotToolPolicy(rawPolicy),
    skills: safeJsonParse<string[]>(row.skills_json, []),
    scheduleIds: safeJsonParse<string[]>(row.schedule_ids_json, []),
    notes: row.notes ?? "",
    isBuiltin: row.is_builtin === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToTeam(row: ProjectTeamTemplateRow): ProjectTeamTemplateDTO {
  return {
    id: row.id,
    projectId: row.project_id ?? null,
    name: row.name,
    description: row.description ?? "",
    members: safeJsonParse<ProjectTeamMemberDTO[]>(row.members_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToScopedMemory(row: BotScopedMemoryRow): BotScopedMemoryEntryDTO {
  return {
    id: row.id,
    profileId: row.profile_id,
    projectId: row.project_id ?? null,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class AgentProfileRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  /** Idempotently seeds built-in specialist AgentProfiles without overwriting user edits. */
  public seedBuiltinProfiles(now = Date.now()): number {
    const insertStmt = this.sqlite.db.query(
      `INSERT OR IGNORE INTO agent_profiles (
        id, name, icon, color, provider, model, thinking, isolation_mode,
        bypass_orchestrator, tool_policy_json, skills_json, schedule_ids_json,
        notes, is_builtin, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    const refreshLegacyNoteStmt = this.sqlite.db.query(
      `UPDATE agent_profiles SET notes = ?, updated_at = ? WHERE id = ? AND is_builtin = 1 AND notes = ?`,
    );
    let inserted = 0;
    for (const p of BUILTIN_AGENT_PROFILES) {
      const res = insertStmt.run(
        p.id,
        p.name,
        p.icon,
        p.color,
        p.provider,
        p.model,
        p.thinking,
        p.isolationMode,
        p.bypassOrchestrator ? 1 : 0,
        JSON.stringify(p.toolPolicy),
        JSON.stringify(p.skills),
        JSON.stringify(p.scheduleIds),
        p.notes,
        now,
        now,
      );
      inserted += res.changes;
      const legacyNote = LEGACY_BUILTIN_AGENT_PROFILE_NOTES[p.id];
      if (res.changes === 0 && legacyNote && legacyNote !== p.notes) {
        refreshLegacyNoteStmt.run(p.notes, now, p.id, legacyNote);
      }
    }
    return inserted;
  }

  public listProfiles(includeBuiltin = true): AgentProfileDTO[] {
    const rows = includeBuiltin
      ? (this.sqlite.db
          .query("SELECT * FROM agent_profiles ORDER BY is_builtin DESC, name ASC")
          .all() as AgentProfileRow[])
      : (this.sqlite.db
          .query("SELECT * FROM agent_profiles WHERE is_builtin = 0 ORDER BY name ASC")
          .all() as AgentProfileRow[]);
    return rows.map(rowToProfile);
  }

  public getProfile(profileId: string): AgentProfileDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM agent_profiles WHERE id = ?")
      .get(profileId) as AgentProfileRow | null;
    return row ? rowToProfile(row) : null;
  }

  public upsertProfile(input: AgentProfileInput): AgentProfileDTO {
    const now = Date.now();
    const id = input.id?.trim() || `prof_${uuidv7()}`;
    const existing = this.getProfile(id);
    const toolPolicy = normalizeBotToolPolicy(input.toolPolicy);
    const isolationMode = normalizeIsolationMode(input.isolationMode);

    if (existing) {
      this.sqlite.db
        .query(
          `UPDATE agent_profiles
           SET name = ?, icon = ?, color = ?, provider = ?, model = ?, thinking = ?,
               isolation_mode = ?, bypass_orchestrator = ?, tool_policy_json = ?,
               skills_json = ?, schedule_ids_json = ?, notes = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name.trim(),
          input.icon || existing.icon,
          input.color || existing.color,
          input.provider ?? null,
          input.model ?? null,
          input.thinking ?? null,
          isolationMode,
          input.bypassOrchestrator ? 1 : 0,
          JSON.stringify(toolPolicy),
          JSON.stringify(input.skills ?? []),
          JSON.stringify(input.scheduleIds ?? []),
          input.notes ?? "",
          now,
          id,
        );
    } else {
      this.sqlite.db
        .query(
          `INSERT INTO agent_profiles (
            id, name, icon, color, provider, model, thinking, isolation_mode,
            bypass_orchestrator, tool_policy_json, skills_json, schedule_ids_json,
            notes, is_builtin, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          id,
          input.name.trim(),
          input.icon || "cpu",
          input.color || "#88C0D0",
          input.provider ?? null,
          input.model ?? null,
          input.thinking ?? null,
          isolationMode,
          input.bypassOrchestrator ? 1 : 0,
          JSON.stringify(toolPolicy),
          JSON.stringify(input.skills ?? []),
          JSON.stringify(input.scheduleIds ?? []),
          input.notes ?? "",
          now,
          now,
        );
    }
    return this.getProfile(id)!;
  }

  public deleteProfile(profileId: string): boolean {
    const existing = this.getProfile(profileId);
    if (!existing || existing.isBuiltin) return false;
    const res = this.sqlite.db
      .query("DELETE FROM agent_profiles WHERE id = ? AND is_builtin = 0")
      .run(profileId);
    return res.changes > 0;
  }

  // ---- Project Team Templates ----

  public listTeams(projectId?: string): ProjectTeamTemplateDTO[] {
    const rows = projectId
      ? (this.sqlite.db
          .query(
            `SELECT * FROM project_team_templates
             WHERE project_id = ? OR project_id IS NULL
             ORDER BY CASE WHEN project_id = ? THEN 0 ELSE 1 END, updated_at DESC`,
          )
          .all(projectId, projectId) as ProjectTeamTemplateRow[])
      : (this.sqlite.db
          .query("SELECT * FROM project_team_templates ORDER BY updated_at DESC")
          .all() as ProjectTeamTemplateRow[]);
    return rows.map(rowToTeam);
  }

  public getTeam(teamId: string): ProjectTeamTemplateDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM project_team_templates WHERE id = ?")
      .get(teamId) as ProjectTeamTemplateRow | null;
    return row ? rowToTeam(row) : null;
  }

  public upsertTeam(input: ProjectTeamTemplateInput): ProjectTeamTemplateDTO {
    const now = Date.now();
    const id = input.id?.trim() || `team_${uuidv7()}`;
    const existing = this.getTeam(id);
    const projectId = input.projectId ?? null;
    const membersJson = JSON.stringify(input.members ?? []);
    if (existing) {
      this.sqlite.db
        .query(
          `UPDATE project_team_templates
           SET project_id = ?, name = ?, description = ?, members_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(projectId, input.name.trim(), input.description ?? "", membersJson, now, id);
    } else {
      this.sqlite.db
        .query(
          `INSERT INTO project_team_templates (
            id, project_id, name, description, members_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, projectId, input.name.trim(), input.description ?? "", membersJson, now, now);
    }
    return this.getTeam(id)!;
  }

  public deleteTeam(teamId: string): boolean {
    const res = this.sqlite.db
      .query("DELETE FROM project_team_templates WHERE id = ?")
      .run(teamId);
    return res.changes > 0;
  }

  // ---- Opt-in Scoped Bot Memory (isolated from global_memory & project_memory) ----

  public listScopedMemory(
    profileId: string,
    projectId?: string,
    limit = 30,
  ): BotScopedMemoryEntryDTO[] {
    const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = projectId
      ? (this.sqlite.db
          .query(
            `SELECT * FROM bot_scoped_memory
             WHERE profile_id = ? AND (project_id = ? OR project_id IS NULL)
             ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(profileId, projectId, bounded) as BotScopedMemoryRow[])
      : (this.sqlite.db
          .query(
            `SELECT * FROM bot_scoped_memory
             WHERE profile_id = ?
             ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(profileId, bounded) as BotScopedMemoryRow[]);
    return rows.map(rowToScopedMemory);
  }

  /**
   * Ensures a shadow row exists in `agent_profiles` for a unified `role_profiles` entry so
   * `bot_scoped_memory(profile_id REFERENCES agent_profiles(id))` foreign keys stay valid
   * without any destructive schema migration.
   */
  public ensureMirrorRowForRole(role: RoleProfileDTO): void {
    const projected = roleProfileToAgentProfileDTO(role);
    const now = Date.now();
    this.sqlite.db
      .query(
        `INSERT OR IGNORE INTO agent_profiles (
           id, name, icon, color, provider, model, thinking, isolation_mode,
           bypass_orchestrator, tool_policy_json, skills_json, schedule_ids_json,
           notes, is_builtin, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        projected.id,
        projected.name,
        projected.icon,
        projected.color,
        projected.provider,
        projected.model,
        projected.thinking,
        projected.isolationMode,
        projected.bypassOrchestrator ? 1 : 0,
        JSON.stringify(projected.toolPolicy),
        JSON.stringify(projected.skills),
        JSON.stringify(projected.scheduleIds),
        projected.notes,
        projected.isBuiltin ? 1 : 0,
        projected.createdAt || now,
        projected.updatedAt || now,
      );
  }

  public writeScopedMemory(input: {
    profileId: string;
    projectId?: string | null;
    content: string;
    resolvedRole?: RoleProfileDTO | null;
  }): BotScopedMemoryEntryDTO {
    let targetProfileId = input.profileId.trim();
    const role = input.resolvedRole ?? null;
    const legacyProfile = this.getProfile(targetProfileId);
    const effectiveScopedMemory =
      role !== null
        ? normalizeBotToolPolicy(role.toolPolicy ?? null).scopedMemory ||
          (legacyProfile?.toolPolicy.scopedMemory === true)
        : legacyProfile?.toolPolicy.scopedMemory === true;

    if (!role && !legacyProfile) {
      throw new Error(`AgentProfile not found: ${input.profileId}`);
    }
    if (!effectiveScopedMemory) {
      throw new Error(
        `AgentProfile '${role?.id ?? legacyProfile!.id}' does not enable scopedMemory in toolPolicy`,
      );
    }
    if (!legacyProfile && role) {
      this.ensureMirrorRowForRole(role);
      targetProfileId = role.id;
    }
    const safeContent = assertSafeGlobalMemoryContent(input.content);
    const now = Date.now();
    const id = `bm_${uuidv7()}`;
    this.sqlite.db
      .query(
        `INSERT INTO bot_scoped_memory (id, profile_id, project_id, content, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, targetProfileId, input.projectId ?? null, safeContent, now, now);
    const row = this.sqlite.db
      .query("SELECT * FROM bot_scoped_memory WHERE id = ?")
      .get(id) as BotScopedMemoryRow;
    return rowToScopedMemory(row);
  }

  public listScopedMemoryUnified(
    profileId: string,
    projectId?: string,
    limit = 30,
  ): BotScopedMemoryEntryDTO[] {
    const trimmed = profileId.trim();
    const aliased = resolveRoleIdAlias(trimmed);
    const keys = aliased && aliased !== trimmed ? [trimmed, aliased] : [trimmed];
    const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
    if (keys.length === 1) {
      return this.listScopedMemory(keys[0]!, projectId, bounded);
    }
    const rows = projectId
      ? (this.sqlite.db
          .query(
            `SELECT * FROM bot_scoped_memory
             WHERE profile_id IN (?, ?) AND (project_id = ? OR project_id IS NULL)
             ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(keys[0]!, keys[1]!, projectId, bounded) as BotScopedMemoryRow[])
      : (this.sqlite.db
          .query(
            `SELECT * FROM bot_scoped_memory
             WHERE profile_id IN (?, ?)
             ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(keys[0]!, keys[1]!, bounded) as BotScopedMemoryRow[]);
    return rows.map(rowToScopedMemory);
  }
}
