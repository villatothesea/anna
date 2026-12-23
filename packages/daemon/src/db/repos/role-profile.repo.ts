import {
  AnnaRpcError,
  getBuiltinRoleProfileDefault,
  JSON_RPC_ERRORS,
  normalizeBotToolPolicy,
  normalizeIsolationMode,
  normalizeRoleCode,
  normalizeRoleGroupId,
  normalizeRoleGroupIds,
  resolveRoleIdAlias,
  ROLE_GROUP_CODING_ID,
  ROLE_GROUP_UNGROUPED_ID,
  sanitizeRoleAllowedPaths,
  sanitizeRoleModelTarget,
  type BotToolPolicy,
  type BotToolPolicyInput,
  type IsolationMode,
  type RoleGroupDTO,
  type RoleModelTargetDTO,
  type RoleProfileDTO,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface RoleProfileRow {
  id: string;
  code: string;
  name: string;
  description: string;
  group_id?: string | null;
  group_ids_json?: string | null;
  isolation_mode: string;
  primary_model_json: string;
  fallback_model_json: string | null;
  role_prompt: string;
  skills_json: string;
  allowed_paths_json?: string | null;
  tool_policy_json?: string | null;
  bypass_orchestrator?: number | null;
  builtin: number;
  created_at: number;
  updated_at: number;
}

interface RoleGroupRow {
  id: string;
  name: string;
  sort_order: number;
  builtin: number;
  created_at: number;
  updated_at: number;
}

const FALLBACK_DEFAULT_MODEL: RoleModelTargetDTO = {
  cli: "antigravity",
  modelId: "gemini-4-neon",
  thinking: "high",
};

function sanitizeSkills(skills: unknown): string[] {
  if (!Array.isArray(skills)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of skills) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export class RoleProfileRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: RoleProfileRow): RoleProfileDTO {
    const primary =
      sanitizeRoleModelTarget(safeJsonParse<unknown>(row.primary_model_json, null)) ??
      { ...FALLBACK_DEFAULT_MODEL };
    const fallback = row.fallback_model_json
      ? sanitizeRoleModelTarget(safeJsonParse<unknown>(row.fallback_model_json, null))
      : null;
    const rawPolicyStr = (row.tool_policy_json ?? "").trim();
    let toolPolicy: BotToolPolicy;
    if (!rawPolicyStr || rawPolicyStr === "{}") {
      const builtinSeed = getBuiltinRoleProfileDefault(row.id) ?? getBuiltinRoleProfileDefault(row.code);
      toolPolicy = normalizeBotToolPolicy(builtinSeed?.toolPolicy ?? null);
    } else {
      const parsedPolicy = safeJsonParse<BotToolPolicyInput | null>(rawPolicyStr, null);
      toolPolicy = normalizeBotToolPolicy(parsedPolicy);
    }
    const groupIds = this.parseRowGroupIds(row);
    const allowedPaths = row.allowed_paths_json
      ? sanitizeRoleAllowedPaths(safeJsonParse<unknown>(row.allowed_paths_json, []))
      : [];
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      description: row.description ?? "",
      groupId: groupIds[0] ?? ROLE_GROUP_UNGROUPED_ID,
      groupIds,
      isolationMode: normalizeIsolationMode(row.isolation_mode, "worktree"),
      primaryModel: primary,
      fallbackModel: fallback,
      rolePrompt: row.role_prompt ?? "",
      skills: sanitizeSkills(safeJsonParse<unknown>(row.skills_json, [])),
      ...(allowedPaths.length > 0 ? { allowedPaths } : {}),
      toolPolicy,
      bypassOrchestrator: row.bypass_orchestrator === 1,
      builtin: row.builtin === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapGroup(row: RoleGroupRow): RoleGroupDTO {
    return {
      id: row.id,
      name: row.name,
      sortOrder: row.sort_order,
      builtin: row.builtin === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private parseRowGroupIds(row: Pick<RoleProfileRow, "group_id" | "group_ids_json">): string[] {
    if (typeof row.group_ids_json === "string" && row.group_ids_json.trim().length > 0) {
      return normalizeRoleGroupIds(safeJsonParse<unknown>(row.group_ids_json, []));
    }
    const legacy = normalizeRoleGroupId(row.group_id);
    return legacy === ROLE_GROUP_UNGROUPED_ID ? [] : [legacy];
  }

  private getValidGroupIdSet(): Set<string> {
    const rows = this.sqlite.db
      .query("SELECT id FROM role_groups WHERE id <> ?")
      .all(ROLE_GROUP_UNGROUPED_ID) as Array<{ id: string }>;
    return new Set(rows.map((r) => r.id));
  }

  private resolveStoredGroupIds(
    groupIds?: readonly string[] | null,
    legacyGroupId?: string | null,
    validSet?: Set<string>,
  ): string[] {
    const allowed = validSet ?? this.getValidGroupIdSet();
    const rawList =
      groupIds !== undefined && groupIds !== null
        ? normalizeRoleGroupIds(groupIds)
        : (() => {
            const norm = normalizeRoleGroupId(legacyGroupId);
            return norm === ROLE_GROUP_UNGROUPED_ID ? [] : [norm];
          })();
    return rawList.filter((id) => allowed.has(id));
  }

  public listGroups(): RoleGroupDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM role_groups ORDER BY sort_order ASC, created_at ASC, name ASC")
      .all() as RoleGroupRow[];
    return rows.map((r) => this.mapGroup(r));
  }

  public getGroupById(id: string): RoleGroupDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM role_groups WHERE id = ?")
      .get(id) as RoleGroupRow | null;
    return row ? this.mapGroup(row) : null;
  }

  public createGroup(name: string): RoleGroupDTO {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new AnnaRpcError("INVALID_PARAMS", "Role group name is required", JSON_RPC_ERRORS.INVALID_PARAMS);
    }
    const dup = this.sqlite.db
      .query("SELECT id FROM role_groups WHERE LOWER(name) = LOWER(?) LIMIT 1")
      .get(trimmed) as { id: string } | null;
    if (dup) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Role group "${trimmed}" already exists`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }
    const now = Date.now();
    const id = uuidv7("rgrp");
    const maxRow = this.sqlite.db
      .query("SELECT COALESCE(MAX(sort_order), 50) AS m FROM role_groups WHERE id <> ?")
      .get(ROLE_GROUP_UNGROUPED_ID) as { m: number };
    const nextOrder = Math.min(990, Math.max(20, (maxRow?.m ?? 50) + 10));
    this.sqlite.db
      .query(
        `INSERT INTO role_groups (id, name, sort_order, builtin, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?)`,
      )
      .run(id, trimmed, nextOrder, now, now);
    return this.getGroupById(id)!;
  }

  public updateGroup(id: string, name: string): RoleGroupDTO {
    const existing = this.getGroupById(id);
    if (!existing) {
      throw new AnnaRpcError("NOT_FOUND", `Role group not found: ${id}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (existing.id === ROLE_GROUP_UNGROUPED_ID || existing.id === ROLE_GROUP_CODING_ID || existing.builtin) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Built-in role group "${existing.name}" cannot be renamed`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const trimmed = name.trim();
    if (!trimmed) {
      throw new AnnaRpcError("INVALID_PARAMS", "Role group name is required", JSON_RPC_ERRORS.INVALID_PARAMS);
    }
    const dup = this.sqlite.db
      .query("SELECT id FROM role_groups WHERE LOWER(name) = LOWER(?) AND id <> ? LIMIT 1")
      .get(trimmed, id) as { id: string } | null;
    if (dup) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Role group "${trimmed}" already exists`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }
    this.sqlite.db
      .query("UPDATE role_groups SET name = ?, updated_at = ? WHERE id = ?")
      .run(trimmed, Date.now(), id);
    return this.getGroupById(id)!;
  }

  public reorderGroups(orderedIds: readonly string[]): RoleGroupDTO[] {
    const existing = this.listGroups();
    const nonUngrouped = existing.filter((g) => g.id !== ROLE_GROUP_UNGROUPED_ID);
    const byId = new Map(nonUngrouped.map((g) => [g.id, g]));
    const seen = new Set<string>();
    const finalOrder: string[] = [];

    for (const raw of orderedIds) {
      const id = raw.trim();
      if (!id || id === ROLE_GROUP_UNGROUPED_ID || seen.has(id) || !byId.has(id)) continue;
      seen.add(id);
      finalOrder.push(id);
    }
    for (const grp of nonUngrouped) {
      if (!seen.has(grp.id)) {
        seen.add(grp.id);
        finalOrder.push(grp.id);
      }
    }

    const now = Date.now();
    this.sqlite.transaction(() => {
      const stmt = this.sqlite.db.query(
        "UPDATE role_groups SET sort_order = ?, updated_at = ? WHERE id = ?",
      );
      finalOrder.forEach((id, idx) => {
        stmt.run((idx + 1) * 10, now, id);
      });
      const ungroupedOrder = Math.max(1000, (finalOrder.length + 1) * 10 + 100);
      stmt.run(ungroupedOrder, now, ROLE_GROUP_UNGROUPED_ID);
    });
    return this.listGroups();
  }

  public deleteGroup(id: string): boolean {
    const existing = this.getGroupById(id);
    if (!existing) {
      throw new AnnaRpcError("NOT_FOUND", `Role group not found: ${id}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (existing.id === ROLE_GROUP_UNGROUPED_ID || existing.id === ROLE_GROUP_CODING_ID || existing.builtin) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Built-in role group "${existing.name}" cannot be deleted`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    return this.sqlite.transaction(() => {
      const now = Date.now();
      const rows = this.sqlite.db
        .query("SELECT id, group_id, group_ids_json FROM role_profiles")
        .all() as Array<{ id: string; group_id: string | null; group_ids_json: string | null }>;
      const updStmt = this.sqlite.db.query(
        "UPDATE role_profiles SET group_id = ?, group_ids_json = ?, updated_at = ? WHERE id = ?",
      );
      for (const row of rows) {
        const curIds = this.parseRowGroupIds(row);
        if (curIds.includes(id) || row.group_id === id) {
          const nextIds = curIds.filter((gid) => gid !== id);
          updStmt.run(nextIds[0] ?? null, JSON.stringify(nextIds), now, row.id);
        }
      }
      const res = this.sqlite.db.query("DELETE FROM role_groups WHERE id = ?").run(id);
      return res.changes > 0;
    });
  }

  public batchUpdateGroups(assignments: Record<string, readonly string[]>): RoleProfileDTO[] {
    const validSet = this.getValidGroupIdSet();
    const now = Date.now();
    this.sqlite.transaction(() => {
      const existsStmt = this.sqlite.db.query("SELECT id FROM role_profiles WHERE id = ? LIMIT 1");
      const updStmt = this.sqlite.db.query(
        "UPDATE role_profiles SET group_id = ?, group_ids_json = ?, updated_at = ? WHERE id = ?",
      );
      for (const [rawRoleId, rawGroupIds] of Object.entries(assignments)) {
        const roleId = rawRoleId.trim();
        if (!roleId) continue;
        if (!existsStmt.get(roleId)) continue;
        const nextIds = this.resolveStoredGroupIds(rawGroupIds, undefined, validSet);
        updStmt.run(nextIds[0] ?? null, JSON.stringify(nextIds), now, roleId);
      }
    });
    return this.list();
  }

  public list(): RoleProfileDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM role_profiles ORDER BY builtin DESC, created_at ASC, code ASC")
      .all() as RoleProfileRow[];
    return rows.map((r) => this.map(r));
  }

  public getById(id: string): RoleProfileDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM role_profiles WHERE id = ?")
      .get(id) as RoleProfileRow | null;
    return row ? this.map(row) : null;
  }

  public getByIdOrCode(ref: string): RoleProfileDTO | null {
    const trimmed = ref.trim();
    if (!trimmed) return null;
    const row = this.sqlite.db
      .query("SELECT * FROM role_profiles WHERE id = ? OR LOWER(code) = LOWER(?) LIMIT 1")
      .get(trimmed, trimmed) as RoleProfileRow | null;
    if (row) return this.map(row);
    const aliased = resolveRoleIdAlias(trimmed);
    if (aliased && aliased.toLowerCase() !== trimmed.toLowerCase()) {
      const aliasRow = this.sqlite.db
        .query("SELECT * FROM role_profiles WHERE id = ? OR LOWER(code) = LOWER(?) LIMIT 1")
        .get(aliased, aliased) as RoleProfileRow | null;
      if (aliasRow) return this.map(aliasRow);
    }
    return null;
  }

  public create(input: {
    id?: string;
    code: string;
    name: string;
    description?: string;
    groupId?: string | null;
    groupIds?: string[];
    isolationMode?: IsolationMode;
    primaryModel: RoleModelTargetDTO;
    fallbackModel?: RoleModelTargetDTO | null;
    rolePrompt?: string;
    skills?: string[];
    allowedPaths?: string[];
    toolPolicy?: BotToolPolicyInput;
    bypassOrchestrator?: boolean;
    builtin?: boolean;
  }): RoleProfileDTO {
    const code = normalizeRoleCode(input.code);
    const dup = this.sqlite.db
      .query("SELECT id FROM role_profiles WHERE LOWER(code) = LOWER(?) LIMIT 1")
      .get(code) as { id: string } | null;
    if (dup) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Role profile with code "${code}" already exists`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const id = input.id?.trim() || uuidv7("role");
    const dupId = this.sqlite.db
      .query("SELECT id FROM role_profiles WHERE id = ? LIMIT 1")
      .get(id) as { id: string } | null;
    if (dupId) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Role profile with id "${id}" already exists`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const now = Date.now();
    const primaryModel = sanitizeRoleModelTarget(input.primaryModel);
    if (!primaryModel) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "primaryModel must include valid cli, modelId, and thinking",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const fallbackModel =
      input.fallbackModel === null || input.fallbackModel === undefined
        ? null
        : sanitizeRoleModelTarget(input.fallbackModel);
    const toolPolicy = normalizeBotToolPolicy(input.toolPolicy ?? null);
    const storedGroupIds = this.resolveStoredGroupIds(input.groupIds, input.groupId);
    const storedGroupId = storedGroupIds[0] ?? null;
    const allowedPaths = sanitizeRoleAllowedPaths(input.allowedPaths ?? []);

    this.sqlite.db
      .query(
        `INSERT INTO role_profiles (
           id, code, name, description, group_id, group_ids_json, isolation_mode,
           primary_model_json, fallback_model_json, role_prompt, skills_json,
           allowed_paths_json, tool_policy_json, bypass_orchestrator, builtin, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        code,
        input.name.trim(),
        (input.description ?? "").trim(),
        storedGroupId,
        JSON.stringify(storedGroupIds),
        normalizeIsolationMode(input.isolationMode, "worktree"),
        JSON.stringify(primaryModel),
        fallbackModel ? JSON.stringify(fallbackModel) : null,
        (input.rolePrompt ?? "").trim(),
        JSON.stringify(sanitizeSkills(input.skills ?? [])),
        allowedPaths.length > 0 ? JSON.stringify(allowedPaths) : null,
        JSON.stringify(toolPolicy),
        input.bypassOrchestrator ? 1 : 0,
        input.builtin ? 1 : 0,
        now,
        now,
      );

    return this.getById(id)!;
  }

  public update(
    id: string,
    patch: {
      code?: string;
      name?: string;
      description?: string;
      groupId?: string | null;
      groupIds?: string[];
      isolationMode?: IsolationMode;
      primaryModel?: RoleModelTargetDTO;
      fallbackModel?: RoleModelTargetDTO | null;
      rolePrompt?: string;
      skills?: string[];
      allowedPaths?: string[] | null;
      toolPolicy?: BotToolPolicyInput;
      bypassOrchestrator?: boolean;
    },
  ): RoleProfileDTO {
    const current = this.getById(id);
    if (!current) {
      throw new AnnaRpcError("NOT_FOUND", `Role profile not found: ${id}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const nextCode = patch.code !== undefined ? normalizeRoleCode(patch.code) : current.code;
    if (nextCode.toLowerCase() !== current.code.toLowerCase()) {
      const dup = this.sqlite.db
        .query("SELECT id FROM role_profiles WHERE LOWER(code) = LOWER(?) AND id <> ? LIMIT 1")
        .get(nextCode, id) as { id: string } | null;
      if (dup) {
        throw new AnnaRpcError(
          "CONFLICT",
          `Role profile with code "${nextCode}" already exists`,
          JSON_RPC_ERRORS.CONFLICT,
        );
      }
    }

    const nextPrimary =
      patch.primaryModel !== undefined
        ? sanitizeRoleModelTarget(patch.primaryModel)
        : current.primaryModel;
    if (!nextPrimary) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "primaryModel must include valid cli, modelId, and thinking",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const nextFallback =
      patch.fallbackModel === undefined
        ? current.fallbackModel
        : patch.fallbackModel === null
          ? null
          : sanitizeRoleModelTarget(patch.fallbackModel);

    const nextToolPolicy =
      patch.toolPolicy !== undefined
        ? normalizeBotToolPolicy({
            ...(current.toolPolicy ?? {}),
            ...patch.toolPolicy,
          })
        : normalizeBotToolPolicy(current.toolPolicy ?? null);
    const nextBypassOrchestrator =
      patch.bypassOrchestrator !== undefined
        ? patch.bypassOrchestrator
        : current.bypassOrchestrator === true;
    const nextStoredGroupIds =
      patch.groupIds !== undefined
        ? this.resolveStoredGroupIds(patch.groupIds)
        : patch.groupId !== undefined
          ? this.resolveStoredGroupIds(undefined, patch.groupId)
          : this.resolveStoredGroupIds(current.groupIds, current.groupId);
    const nextStoredGroupId = nextStoredGroupIds[0] ?? null;
    const nextAllowedPaths =
      patch.allowedPaths === undefined
        ? sanitizeRoleAllowedPaths(current.allowedPaths ?? [])
        : patch.allowedPaths === null
          ? []
          : sanitizeRoleAllowedPaths(patch.allowedPaths);

    const now = Date.now();
    this.sqlite.db
      .query(
        `UPDATE role_profiles SET
           code = ?,
           name = ?,
           description = ?,
           group_id = ?,
           group_ids_json = ?,
           isolation_mode = ?,
           primary_model_json = ?,
           fallback_model_json = ?,
           role_prompt = ?,
           skills_json = ?,
           allowed_paths_json = ?,
           tool_policy_json = ?,
           bypass_orchestrator = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextCode,
        patch.name !== undefined ? patch.name.trim() || current.name : current.name,
        patch.description !== undefined ? patch.description.trim() : current.description,
        nextStoredGroupId,
        JSON.stringify(nextStoredGroupIds),
        patch.isolationMode !== undefined
          ? normalizeIsolationMode(patch.isolationMode, current.isolationMode)
          : current.isolationMode,
        JSON.stringify(nextPrimary),
        nextFallback ? JSON.stringify(nextFallback) : null,
        patch.rolePrompt !== undefined ? patch.rolePrompt.trim() : current.rolePrompt,
        JSON.stringify(patch.skills !== undefined ? sanitizeSkills(patch.skills) : current.skills),
        nextAllowedPaths.length > 0 ? JSON.stringify(nextAllowedPaths) : null,
        JSON.stringify(nextToolPolicy),
        nextBypassOrchestrator ? 1 : 0,
        now,
        id,
      );

    return this.getById(id)!;
  }

  public delete(id: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM role_profiles WHERE id = ?").run(id);
    return res.changes > 0;
  }
}
