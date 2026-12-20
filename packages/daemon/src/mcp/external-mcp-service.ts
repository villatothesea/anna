import {
  AnnaRpcError,
  JSON_RPC_ERRORS,
  type ExternalMcpBindingsDTO,
  type ExternalMcpJsonValidationResultDTO,
  type ExternalMcpScope,
  type ExternalMcpServerDTO,
  type ExternalMcpTransport,
  type ParsedExternalMcpServerInput,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type {
  ExternalMcpRepo,
  ExternalMcpTargetContext,
} from "../db/repos/external-mcp.repo.ts";
import type { ExtraMcpServerConfig } from "../harness/driver.interface.ts";
import { RESERVED_ANNA_MCP_SERVER_NAMES } from "./server-names.ts";

export const RESERVED_MCP_SERVER_NAMES: ReadonlySet<string> = RESERVED_ANNA_MCP_SERVER_NAMES;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normalizeStringRecord(raw: unknown, fieldName: string): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Field '${fieldName}' must be a key-value string object.`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim();
    if (!key) continue;
    if (typeof v === "string") {
      out[key] = v;
    } else if (typeof v === "number" || typeof v === "boolean") {
      out[key] = String(v);
    } else {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Field '${fieldName}.${key}' must be a string.`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
  }
  return out;
}

function normalizeStringArray(raw: unknown, fieldName: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Field '${fieldName}' must be an array of strings.`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  return raw.map((item, idx) => {
    if (typeof item === "string") return item;
    if (typeof item === "number" || typeof item === "boolean") return String(item);
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Field '${fieldName}[${idx}]' must be a string.`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  });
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

export function normalizeBindings(input?: {
  bindings?: Partial<ExternalMcpBindingsDTO>;
  groupIds?: string[];
  projectIds?: string[];
  subAgentIds?: string[];
}): ExternalMcpBindingsDTO {
  return {
    groupIds: dedupeIds([...(input?.bindings?.groupIds ?? []), ...(input?.groupIds ?? [])]),
    projectIds: dedupeIds([...(input?.bindings?.projectIds ?? []), ...(input?.projectIds ?? [])]),
    subAgentIds: dedupeIds([...(input?.bindings?.subAgentIds ?? []), ...(input?.subAgentIds ?? [])]),
  };
}

export function validateServerName(rawName: string): string {
  const name = rawName.trim();
  if (!name) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      "MCP server name cannot be empty.",
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  if (name.length > 80) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      "MCP server name must be at most 80 characters.",
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  if (RESERVED_MCP_SERVER_NAMES.has(name.toLowerCase())) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Server name '${name}' is reserved for ANNA's built-in MCP server and cannot be overridden.`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  return name;
}

export function validateHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Invalid MCP server URL: '${trimmed}'.`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `MCP server URL must use http:// or https:// (got '${parsed.protocol}').`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  return trimmed;
}

function validateAndNormalizeConfig(input: {
  name: string;
  description: string;
  enabled: boolean;
  transport: ExternalMcpTransport;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  url?: string | null;
  headers?: Record<string, string>;
  scope: ExternalMcpScope;
  bindings: ExternalMcpBindingsDTO;
}): {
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
} {
  const name = validateServerName(input.name);
  const description = input.description.trim();
  const bindings = normalizeBindings({ bindings: input.bindings });

  if (input.transport === "stdio") {
    const command = input.command?.trim() ?? "";
    if (!command) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `MCP server '${name}' with transport 'stdio' requires a non-empty 'command'.`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    return {
      name,
      description,
      enabled: input.enabled,
      transport: "stdio",
      command,
      args: [...(input.args ?? [])],
      env: { ...(input.env ?? {}) },
      url: null,
      headers: {},
      scope: input.scope,
      bindings,
    };
  }

  const rawUrl = input.url?.trim() ?? "";
  if (!rawUrl) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `MCP server '${name}' with transport '${input.transport}' requires a valid 'url'.`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  const url = validateHttpUrl(rawUrl);
  return {
    name,
    description,
    enabled: input.enabled,
    transport: input.transport,
    command: null,
    args: [],
    env: {},
    url,
    headers: { ...(input.headers ?? {}) },
    scope: input.scope,
    bindings,
  };
}

function inferTransportFromRaw(raw: Record<string, unknown>, url: string | null): ExternalMcpTransport | null {
  const rawType = typeof raw.transport === "string"
    ? raw.transport.trim().toLowerCase()
    : typeof raw.type === "string"
      ? raw.type.trim().toLowerCase()
      : "";

  if (rawType === "stdio" || rawType === "local") return "stdio";
  if (rawType === "sse") return "sse";
  if (
    rawType === "http" ||
    rawType === "streamable-http" ||
    rawType === "streamable_http" ||
    rawType === "streamablehttp" ||
    rawType === "remote"
  ) {
    return "http";
  }

  if (raw.command !== undefined && raw.command !== null) return "stdio";
  if (url) {
    try {
      const parsed = new URL(url);
      if (/\/sse\/?$/i.test(parsed.pathname)) return "sse";
    } catch {
      // let URL validation report the error later
    }
    return "http";
  }
  return null;
}

function parseSingleJsonEntry(
  name: string,
  raw: unknown,
): { entry?: ParsedExternalMcpServerInput; error?: string; warning?: string } {
  if (!isRecord(raw)) {
    return { error: `Server '${name}' config must be a JSON object.` };
  }

  try {
    const validatedName = validateServerName(name);
    const rawUrl =
      typeof raw.url === "string"
        ? raw.url
        : typeof raw.serverUrl === "string"
          ? raw.serverUrl
          : typeof raw.server_url === "string"
            ? raw.server_url
            : null;

    const transport = inferTransportFromRaw(raw, rawUrl);
    if (!transport) {
      return {
        error: `Server '${validatedName}' must specify either 'command' (stdio) or 'url' (http/sse).`,
      };
    }

    const enabled =
      typeof raw.enabled === "boolean"
        ? raw.enabled
        : typeof raw.disabled === "boolean"
          ? !raw.disabled
          : true;

    const description = typeof raw.description === "string" ? raw.description.trim() : "";

    if (transport === "stdio") {
      let command = "";
      let args: string[] = [];
      if (Array.isArray(raw.command)) {
        const parts = normalizeStringArray(raw.command, `${validatedName}.command`);
        if (parts.length === 0 || !parts[0]?.trim()) {
          return { error: `Server '${validatedName}' has an empty 'command' array.` };
        }
        command = parts[0].trim();
        args = [...parts.slice(1), ...normalizeStringArray(raw.args, `${validatedName}.args`)];
      } else if (typeof raw.command === "string") {
        command = raw.command.trim();
        args = normalizeStringArray(raw.args, `${validatedName}.args`);
      } else {
        return { error: `Server '${validatedName}' with transport 'stdio' requires 'command'.` };
      }

      if (!command) {
        return { error: `Server '${validatedName}' with transport 'stdio' requires a non-empty 'command'.` };
      }

      const env = normalizeStringRecord(
        raw.env ?? raw.environment,
        `${validatedName}.env`,
      );

      return {
        entry: {
          name: validatedName,
          description,
          enabled,
          transport: "stdio",
          command,
          args,
          env,
          url: null,
          headers: {},
        },
      };
    }

    if (!rawUrl || !rawUrl.trim()) {
      return {
        error: `Server '${validatedName}' with transport '${transport}' requires 'url'.`,
      };
    }
    const url = validateHttpUrl(rawUrl);
    const headers = normalizeStringRecord(raw.headers, `${validatedName}.headers`);

    return {
      entry: {
        name: validatedName,
        description,
        enabled,
        transport,
        command: null,
        args: [],
        env: {},
        url,
        headers,
      },
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Validates and parses standard MCP JSON snippets (Claude/Cursor/Antigravity `mcpServers`,
 * OpenCode `mcp`, single server object, or array of server objects).
 */
export function validateExternalMcpJson(rawJson: string): ExternalMcpJsonValidationResultDTO {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      valid: false,
      servers: [],
      errors: [`Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`],
      warnings: [],
    };
  }

  const rawEntries: Array<{ name: string; config: unknown }> = [];
  if (Array.isArray(parsed)) {
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim()) {
        return {
          valid: false,
          servers: [],
          errors: [`Array item at index ${i} must be an object with a non-empty 'name' field.`],
          warnings: [],
        };
      }
      rawEntries.push({ name: item.name, config: item });
    }
  } else if (isRecord(parsed)) {
    if (isRecord(parsed.mcpServers)) {
      for (const [name, config] of Object.entries(parsed.mcpServers)) {
        rawEntries.push({ name, config });
      }
    } else if (isRecord(parsed.mcp)) {
      for (const [name, config] of Object.entries(parsed.mcp)) {
        rawEntries.push({ name, config });
      }
    } else if (typeof parsed.name === "string" && parsed.name.trim()) {
      rawEntries.push({ name: parsed.name, config: parsed });
    } else {
      // Bare map of `{ "<name>": { command/url } }`
      const entries = Object.entries(parsed);
      if (entries.length > 0 && entries.every(([, v]) => isRecord(v))) {
        for (const [name, config] of entries) {
          rawEntries.push({ name, config });
        }
      } else {
        return {
          valid: false,
          servers: [],
          errors: [
            "Unrecognized MCP JSON structure. Expected { \"mcpServers\": { ... } }, { \"mcp\": { ... } }, a server object with 'name', or an array of server objects.",
          ],
          warnings: [],
        };
      }
    }
  } else {
    return {
      valid: false,
      servers: [],
      errors: ["Top-level JSON value must be an object or array."],
      warnings: [],
    };
  }

  if (rawEntries.length === 0) {
    return {
      valid: false,
      servers: [],
      errors: ["No MCP servers found in the provided JSON."],
      warnings: [],
    };
  }

  const servers: ParsedExternalMcpServerInput[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const seenNames = new Set<string>();

  for (const { name, config } of rawEntries) {
    const res = parseSingleJsonEntry(name, config);
    if (res.warning) warnings.push(res.warning);
    if (res.error) {
      errors.push(res.error);
      continue;
    }
    if (res.entry) {
      const lower = res.entry.name.toLowerCase();
      if (seenNames.has(lower)) {
        errors.push(`Duplicate MCP server name '${res.entry.name}' in JSON.`);
        continue;
      }
      seenNames.add(lower);
      servers.push(res.entry);
    }
  }

  return {
    valid: errors.length === 0 && servers.length > 0,
    servers,
    errors,
    warnings,
  };
}

export function toExtraMcpServerConfig(server: ExternalMcpServerDTO): ExtraMcpServerConfig | null {
  const name = server.name.trim();
  if (!name || RESERVED_MCP_SERVER_NAMES.has(name.toLowerCase())) {
    return null;
  }
  if (server.transport === "stdio") {
    const command = server.command?.trim();
    if (!command) return null;
    return {
      transport: "stdio",
      name,
      command,
      args: [...server.args],
      ...(Object.keys(server.env).length > 0 ? { env: { ...server.env } } : {}),
    };
  }
  const url = server.url?.trim();
  if (!url) return null;
  return {
    transport: server.transport,
    name,
    url,
    ...(Object.keys(server.headers).length > 0 ? { headers: { ...server.headers } } : {}),
  };
}

/**
 * Merges built-in extra MCP servers (e.g. FastSH) with bound external MCP servers,
 * guaranteeing that built-in `anna` can never be overridden and duplicate names are safely deduplicated.
 */
export function mergeExtraMcpServers(
  builtinExtra: ExtraMcpServerConfig[],
  externalServers: ExternalMcpServerDTO[],
): ExtraMcpServerConfig[] {
  const out: ExtraMcpServerConfig[] = [];
  const seen = new Set<string>(RESERVED_MCP_SERVER_NAMES);

  for (const srv of builtinExtra) {
    const key = srv.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(srv);
  }

  for (const ext of externalServers) {
    const cfg = toExtraMcpServerConfig(ext);
    if (!cfg) continue;
    const key = cfg.name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cfg);
  }

  return out;
}

export class ExternalMcpService {
  private readonly repo: ExternalMcpRepo;
  private readonly journal?: EventJournal;

  constructor(repo: ExternalMcpRepo, journal?: EventJournal) {
    this.repo = repo;
    this.journal = journal;
  }

  private emitUpdated(): void {
    this.journal?.append({
      type: "mcp.updated",
      payload: {
        servers: this.repo.list(),
      },
    });
  }

  public list(filter?: {
    scope?: "all" | ExternalMcpScope;
    enabled?: boolean;
    groupId?: string;
    projectId?: string;
    subAgentId?: string;
  }): ExternalMcpServerDTO[] {
    return this.repo.list(filter);
  }

  public create(input: {
    name: string;
    description?: string;
    enabled?: boolean;
    transport: ExternalMcpTransport;
    command?: string | null;
    args?: string[];
    env?: Record<string, string>;
    url?: string | null;
    headers?: Record<string, string>;
    scope?: ExternalMcpScope;
    bindings?: Partial<ExternalMcpBindingsDTO>;
    groupIds?: string[];
    projectIds?: string[];
    subAgentIds?: string[];
  }): ExternalMcpServerDTO {
    const normalized = validateAndNormalizeConfig({
      name: input.name,
      description: input.description ?? "",
      enabled: input.enabled ?? true,
      transport: input.transport,
      command: input.command ?? null,
      args: input.args ?? [],
      env: input.env ?? {},
      url: input.url ?? null,
      headers: input.headers ?? {},
      scope: input.scope ?? "global",
      bindings: normalizeBindings(input),
    });

    const existing = this.repo.getByName(normalized.name);
    if (existing) {
      throw new AnnaRpcError(
        "CONFLICT",
        `External MCP server '${normalized.name}' already exists.`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const created = this.repo.create(normalized);
    this.emitUpdated();
    return created;
  }

  public update(
    id: string,
    patch: {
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
      bindings?: Partial<ExternalMcpBindingsDTO>;
      groupIds?: string[];
      projectIds?: string[];
      subAgentIds?: string[];
    },
  ): ExternalMcpServerDTO {
    const existing = this.repo.getById(id);
    if (!existing) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `External MCP server not found: ${id}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }

    const hasBindingPatch =
      patch.bindings !== undefined ||
      patch.groupIds !== undefined ||
      patch.projectIds !== undefined ||
      patch.subAgentIds !== undefined;

    const mergedBindings: ExternalMcpBindingsDTO = hasBindingPatch
      ? {
          groupIds:
            patch.bindings?.groupIds !== undefined || patch.groupIds !== undefined
              ? dedupeIds([...(patch.bindings?.groupIds ?? []), ...(patch.groupIds ?? [])])
              : existing.bindings.groupIds,
          projectIds:
            patch.bindings?.projectIds !== undefined || patch.projectIds !== undefined
              ? dedupeIds([...(patch.bindings?.projectIds ?? []), ...(patch.projectIds ?? [])])
              : existing.bindings.projectIds,
          subAgentIds:
            patch.bindings?.subAgentIds !== undefined || patch.subAgentIds !== undefined
              ? dedupeIds([...(patch.bindings?.subAgentIds ?? []), ...(patch.subAgentIds ?? [])])
              : existing.bindings.subAgentIds,
        }
      : existing.bindings;

    const normalized = validateAndNormalizeConfig({
      name: patch.name !== undefined ? patch.name : existing.name,
      description: patch.description !== undefined ? patch.description : existing.description,
      enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
      transport: patch.transport !== undefined ? patch.transport : existing.transport,
      command: patch.command !== undefined ? patch.command : existing.command,
      args: patch.args !== undefined ? patch.args : existing.args,
      env: patch.env !== undefined ? patch.env : existing.env,
      url: patch.url !== undefined ? patch.url : existing.url,
      headers: patch.headers !== undefined ? patch.headers : existing.headers,
      scope: patch.scope !== undefined ? patch.scope : existing.scope,
      bindings: mergedBindings,
    });

    const conflict = this.repo.getByName(normalized.name);
    if (conflict && conflict.id !== id) {
      throw new AnnaRpcError(
        "CONFLICT",
        `External MCP server '${normalized.name}' already exists.`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const updated = this.repo.update(id, normalized);
    if (!updated) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `External MCP server not found: ${id}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    this.emitUpdated();
    return updated;
  }

  public toggle(id: string, enabled: boolean): ExternalMcpServerDTO {
    const updated = this.repo.toggle(id, enabled);
    if (!updated) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `External MCP server not found: ${id}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    this.emitUpdated();
    return updated;
  }

  public delete(id: string): { deleted: true; id: string } {
    const ok = this.repo.delete(id);
    if (!ok) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `External MCP server not found: ${id}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    this.emitUpdated();
    return { deleted: true, id };
  }

  public validateJson(rawJson: string): ExternalMcpJsonValidationResultDTO {
    const result = validateExternalMcpJson(rawJson);
    const warnings = [...result.warnings];
    for (const srv of result.servers) {
      if (this.repo.getByName(srv.name)) {
        warnings.push(`Server '${srv.name}' already exists (enable overwriteExisting to replace).`);
      }
    }
    return {
      ...result,
      warnings,
    };
  }

  public importJson(input: {
    json: string;
    scope?: ExternalMcpScope;
    bindings?: Partial<ExternalMcpBindingsDTO>;
    overwriteExisting?: boolean;
  }): {
    imported: ExternalMcpServerDTO[];
    skipped: Array<{ name: string; reason: string }>;
    errors: string[];
  } {
    const validated = validateExternalMcpJson(input.json);
    if (validated.servers.length === 0) {
      return {
        imported: [],
        skipped: [],
        errors: validated.errors,
      };
    }

    const defaultScope: ExternalMcpScope = input.scope ?? "global";
    const defaultBindings = normalizeBindings({ bindings: input.bindings });
    const imported: ExternalMcpServerDTO[] = [];
    const skipped: Array<{ name: string; reason: string }> = [];
    const errors = [...validated.errors];

    for (const srv of validated.servers) {
      const existing = this.repo.getByName(srv.name);
      if (existing && !input.overwriteExisting) {
        skipped.push({
          name: srv.name,
          reason: "Server with the same name already exists",
        });
        continue;
      }

      const normalized = validateAndNormalizeConfig({
        name: srv.name,
        description: srv.description ?? "",
        enabled: srv.enabled ?? true,
        transport: srv.transport,
        command: srv.command ?? null,
        args: srv.args ?? [],
        env: srv.env ?? {},
        url: srv.url ?? null,
        headers: srv.headers ?? {},
        scope: srv.scope ?? defaultScope,
        bindings: srv.bindings ? normalizeBindings({ bindings: srv.bindings }) : defaultBindings,
      });

      if (existing) {
        const updated = this.repo.update(existing.id, normalized);
        if (updated) imported.push(updated);
      } else {
        imported.push(this.repo.create(normalized));
      }
    }

    if (imported.length > 0) {
      this.emitUpdated();
    }

    return { imported, skipped, errors };
  }

  public resolveForTarget(target: ExternalMcpTargetContext): ExtraMcpServerConfig[] {
    const matched = this.repo.listMatchingForTarget(target);
    return mergeExtraMcpServers([], matched);
  }
}
