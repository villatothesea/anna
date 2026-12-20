import type {
  ExternalMcpBindingsDTO,
  ExternalMcpScope,
  ExternalMcpServerDTO,
  ExternalMcpTransport,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { uuidv7 } from "../../utils/id.ts";
import { isReservedAnnaMcpServerName } from "../../mcp/server-names.ts";

interface ExternalMcpServerRow {
  id: string;
  name: string;
  description: string;
  enabled: number;
  transport: ExternalMcpTransport;
  command: string | null;
  args_json: string;
  env_json: string;
  url: string | null;
  headers_json: string;
  scope: ExternalMcpScope;
  target_group_ids_json: string;
  target_project_ids_json: string;
  target_sub_agent_ids_json: string;
  created_at: number;
  updated_at: number;
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

function parseStringRecord(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function dedupeIds(ids: string[] | undefined): string[] {
  if (!ids) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export interface ExternalMcpTargetContext {
  groupId?: string | null;
  projectId?: string | null;
  subAgentId?: string | null;
}

export interface ExternalMcpCreateInput {
  id?: string;
  name: string;
  description: string;
  enabled: boolean;
  transport: ExternalMcpTransport;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  scope: ExternalMcpScope;
  bindings: ExternalMcpBindingsDTO;
}

export interface ExternalMcpUpdatePatch {
  name?: string;
  description?: string;
  enabled?: boolean;
  transport?: ExternalMcpTransport;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  url?: string | null;
  headers?: Record<string, string>;
  scope?: ExternalMcpScope;
  bindings?: ExternalMcpBindingsDTO;
}

export class ExternalMcpRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: ExternalMcpServerRow): ExternalMcpServerDTO {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      enabled: row.enabled === 1,
      transport: row.transport,
      command: row.command,
      args: parseStringArray(row.args_json),
      env: parseStringRecord(row.env_json),
      url: row.url,
      headers: parseStringRecord(row.headers_json),
      scope: row.scope,
      bindings: {
        groupIds: parseStringArray(row.target_group_ids_json),
        projectIds: parseStringArray(row.target_project_ids_json),
        subAgentIds: parseStringArray(row.target_sub_agent_ids_json),
      },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public static matchesTarget(
    server: ExternalMcpServerDTO,
    target: ExternalMcpTargetContext,
  ): boolean {
    if (server.scope === "global") return true;
    const { groupIds, projectIds, subAgentIds } = server.bindings;
    if (target.groupId && groupIds.includes(target.groupId)) return true;
    if (target.projectId && projectIds.includes(target.projectId)) return true;
    if (target.subAgentId && subAgentIds.includes(target.subAgentId)) return true;
    return false;
  }

  public list(filter?: {
    scope?: "all" | ExternalMcpScope;
    enabled?: boolean;
    groupId?: string;
    projectId?: string;
    subAgentId?: string;
  }): ExternalMcpServerDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM external_mcp_servers ORDER BY created_at ASC, rowid ASC")
      .all() as ExternalMcpServerRow[];
    let items = rows.map((r) => this.map(r));
    if (filter?.scope && filter.scope !== "all") {
      items = items.filter((item) => item.scope === filter.scope);
    }
    if (typeof filter?.enabled === "boolean") {
      items = items.filter((item) => item.enabled === filter.enabled);
    }
    if (filter?.groupId || filter?.projectId || filter?.subAgentId) {
      items = items.filter((item) =>
        ExternalMcpRepo.matchesTarget(item, {
          groupId: filter.groupId ?? null,
          projectId: filter.projectId ?? null,
          subAgentId: filter.subAgentId ?? null,
        }),
      );
    }
    return items;
  }

  public getById(id: string): ExternalMcpServerDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM external_mcp_servers WHERE id = ?")
      .get(id) as ExternalMcpServerRow | null;
    return row ? this.map(row) : null;
  }

  public getByName(name: string): ExternalMcpServerDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM external_mcp_servers WHERE LOWER(name) = LOWER(?) LIMIT 1")
      .get(name.trim()) as ExternalMcpServerRow | null;
    return row ? this.map(row) : null;
  }

  public listMatchingForTarget(target: ExternalMcpTargetContext): ExternalMcpServerDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM external_mcp_servers WHERE enabled = 1 ORDER BY created_at ASC, rowid ASC")
      .all() as ExternalMcpServerRow[];
    return rows
      .map((r) => this.map(r))
      .filter((srv) => !isReservedAnnaMcpServerName(srv.name))
      .filter((srv) => ExternalMcpRepo.matchesTarget(srv, target));
  }

  public create(input: ExternalMcpCreateInput): ExternalMcpServerDTO {
    const id = input.id ?? uuidv7("emcp");
    const now = Date.now();
    this.sqlite.db
      .query(
        `INSERT INTO external_mcp_servers (
           id, name, description, enabled, transport,
           command, args_json, env_json, url, headers_json,
           scope, target_group_ids_json, target_project_ids_json, target_sub_agent_ids_json,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.description,
        input.enabled ? 1 : 0,
        input.transport,
        input.command,
        JSON.stringify(input.args),
        JSON.stringify(input.env),
        input.url,
        JSON.stringify(input.headers),
        input.scope,
        JSON.stringify(dedupeIds(input.bindings.groupIds)),
        JSON.stringify(dedupeIds(input.bindings.projectIds)),
        JSON.stringify(dedupeIds(input.bindings.subAgentIds)),
        now,
        now,
      );
    return this.getById(id)!;
  }

  public update(id: string, patch: ExternalMcpUpdatePatch): ExternalMcpServerDTO | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const next: ExternalMcpCreateInput = {
      name: patch.name !== undefined ? patch.name.trim() : existing.name,
      description: patch.description !== undefined ? patch.description : existing.description,
      enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
      transport: patch.transport !== undefined ? patch.transport : existing.transport,
      command: patch.command !== undefined ? patch.command : existing.command,
      args: patch.args !== undefined ? patch.args : existing.args,
      env: patch.env !== undefined ? patch.env : existing.env,
      url: patch.url !== undefined ? patch.url : existing.url,
      headers: patch.headers !== undefined ? patch.headers : existing.headers,
      scope: patch.scope !== undefined ? patch.scope : existing.scope,
      bindings: patch.bindings !== undefined ? patch.bindings : existing.bindings,
    };
    const now = Date.now();
    this.sqlite.db
      .query(
        `UPDATE external_mcp_servers
         SET name = ?, description = ?, enabled = ?, transport = ?,
             command = ?, args_json = ?, env_json = ?, url = ?, headers_json = ?,
             scope = ?, target_group_ids_json = ?, target_project_ids_json = ?, target_sub_agent_ids_json = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.name,
        next.description,
        next.enabled ? 1 : 0,
        next.transport,
        next.command,
        JSON.stringify(next.args),
        JSON.stringify(next.env),
        next.url,
        JSON.stringify(next.headers),
        next.scope,
        JSON.stringify(dedupeIds(next.bindings.groupIds)),
        JSON.stringify(dedupeIds(next.bindings.projectIds)),
        JSON.stringify(dedupeIds(next.bindings.subAgentIds)),
        now,
        id,
      );
    return this.getById(id);
  }

  public toggle(id: string, enabled: boolean): ExternalMcpServerDTO | null {
    const res = this.sqlite.db
      .query("UPDATE external_mcp_servers SET enabled = ?, updated_at = ? WHERE id = ?")
      .run(enabled ? 1 : 0, Date.now(), id);
    if (res.changes === 0) return null;
    return this.getById(id);
  }

  public delete(id: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM external_mcp_servers WHERE id = ?").run(id);
    return res.changes > 0;
  }
}
