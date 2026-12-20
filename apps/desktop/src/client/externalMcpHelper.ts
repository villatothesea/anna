import type {
  ExternalMcpBindingsDTO,
  ExternalMcpJsonValidationResultDTO,
  ExternalMcpScope,
  ExternalMcpServerDTO,
  ExternalMcpTransport,
  ParsedExternalMcpServerInput,
} from "./types";

export const RESERVED_MCP_NAMES = new Set(["anna"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function dedupeIds(ids: readonly string[] | undefined): string[] {
  if (!ids) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function normalizeExternalMcpBindings(
  raw?: Partial<ExternalMcpBindingsDTO> | null,
): ExternalMcpBindingsDTO {
  return {
    groupIds: dedupeIds(Array.isArray(raw?.groupIds) ? raw.groupIds : []),
    projectIds: dedupeIds(Array.isArray(raw?.projectIds) ? raw.projectIds : []),
    subAgentIds: dedupeIds(Array.isArray(raw?.subAgentIds) ? raw.subAgentIds : []),
  };
}

function normalizeStringMap(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim();
    if (!key) continue;
    if (typeof v === "string") out[key] = v;
    else if (typeof v === "number" || typeof v === "boolean") out[key] = String(v);
  }
  return out;
}

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") out.push(item);
    else if (typeof item === "number" || typeof item === "boolean") out.push(String(item));
  }
  return out;
}

export function normalizeExternalMcpServer(raw: unknown): ExternalMcpServerDTO | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!id || !name) return null;
  const transport: ExternalMcpTransport =
    raw.transport === "http" || raw.transport === "sse" ? raw.transport : "stdio";
  const scope: ExternalMcpScope = raw.scope === "targeted" ? "targeted" : "global";
  const now = Date.now();
  return {
    id,
    name,
    description: typeof raw.description === "string" ? raw.description : "",
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
    transport,
    command: typeof raw.command === "string" && raw.command.trim() ? raw.command.trim() : null,
    args: normalizeStringList(raw.args),
    env: normalizeStringMap(raw.env),
    url: typeof raw.url === "string" && raw.url.trim() ? raw.url.trim() : null,
    headers: normalizeStringMap(raw.headers),
    scope,
    bindings: normalizeExternalMcpBindings(
      isRecord(raw.bindings) ? (raw.bindings as Partial<ExternalMcpBindingsDTO>) : undefined,
    ),
    createdAt: typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
  };
}

export function normalizeExternalMcpServerList(raw: unknown): ExternalMcpServerDTO[] {
  if (!Array.isArray(raw)) return [];
  const out: ExternalMcpServerDTO[] = [];
  for (const item of raw) {
    const normalized = normalizeExternalMcpServer(item);
    if (normalized) out.push(normalized);
  }
  return out;
}

export function createInitialDemoMcpServers(): ExternalMcpServerDTO[] {
  const now = Date.now();
  return [
    {
      id: "mcp_demo_context7",
      name: "context7",
      description: "Up-to-date library docs & API references",
      enabled: true,
      transport: "http",
      command: null,
      args: [],
      env: {},
      url: "https://mcp.context7.com/mcp",
      headers: {},
      scope: "global",
      bindings: { groupIds: [], projectIds: [], subAgentIds: [] },
      createdAt: now - 3600_000,
      updatedAt: now - 3600_000,
    },
    {
      id: "mcp_demo_filesystem",
      name: "filesystem",
      description: "Local workspace file inspection server",
      enabled: true,
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
      env: {},
      url: null,
      headers: {},
      scope: "targeted",
      bindings: { groupIds: [], projectIds: ["proj-app-core"], subAgentIds: [] },
      createdAt: now - 1800_000,
      updatedAt: now - 1800_000,
    },
  ];
}

function inferTransportFromRaw(raw: Record<string, unknown>, url: string | null): ExternalMcpTransport | null {
  const rawType =
    typeof raw.transport === "string"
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
      // validated below
    }
    return "http";
  }
  return null;
}

function validateHttpUrlLocal(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Local fallback validator matching daemon's `mcp.validateJson` behavior for demo/offline mode.
 */
export function validateExternalMcpJsonLocal(rawJson: string): ExternalMcpJsonValidationResultDTO {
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
    const trimmedName = name.trim();
    if (!trimmedName) {
      errors.push("MCP server name cannot be empty.");
      continue;
    }
    if (RESERVED_MCP_NAMES.has(trimmedName.toLowerCase())) {
      errors.push(`Server name '${trimmedName}' is reserved for ANNA's built-in MCP server and cannot be overridden.`);
      continue;
    }
    if (!isRecord(config)) {
      errors.push(`Server '${trimmedName}' config must be a JSON object.`);
      continue;
    }
    const rawUrl =
      typeof config.url === "string"
        ? config.url
        : typeof config.serverUrl === "string"
          ? config.serverUrl
          : typeof config.server_url === "string"
            ? config.server_url
            : null;
    const transport = inferTransportFromRaw(config, rawUrl);
    if (!transport) {
      errors.push(`Server '${trimmedName}' must specify either 'command' (stdio) or 'url' (http/sse).`);
      continue;
    }
    const enabled =
      typeof config.enabled === "boolean"
        ? config.enabled
        : typeof config.disabled === "boolean"
          ? !config.disabled
          : true;
    const description = typeof config.description === "string" ? config.description.trim() : "";

    let entry: ParsedExternalMcpServerInput;
    if (transport === "stdio") {
      let command = "";
      let args: string[] = [];
      if (Array.isArray(config.command)) {
        const parts = normalizeStringList(config.command);
        if (parts.length === 0 || !parts[0]?.trim()) {
          errors.push(`Server '${trimmedName}' has an empty 'command' array.`);
          continue;
        }
        command = parts[0].trim();
        args = [...parts.slice(1), ...normalizeStringList(config.args)];
      } else if (typeof config.command === "string") {
        command = config.command.trim();
        args = normalizeStringList(config.args);
      }
      if (!command) {
        errors.push(`Server '${trimmedName}' with transport 'stdio' requires a non-empty 'command'.`);
        continue;
      }
      entry = {
        name: trimmedName,
        description,
        enabled,
        transport: "stdio",
        command,
        args,
        env: normalizeStringMap(config.env ?? config.environment),
        url: null,
        headers: {},
      };
    } else {
      const validUrl = rawUrl ? validateHttpUrlLocal(rawUrl) : null;
      if (!validUrl) {
        errors.push(`Server '${trimmedName}' with transport '${transport}' requires a valid http(s) 'url'.`);
        continue;
      }
      entry = {
        name: trimmedName,
        description,
        enabled,
        transport,
        command: null,
        args: [],
        env: {},
        url: validUrl,
        headers: normalizeStringMap(config.headers),
      };
    }

    const lower = entry.name.toLowerCase();
    if (seenNames.has(lower)) {
      errors.push(`Duplicate MCP server name '${entry.name}' in JSON.`);
      continue;
    }
    seenNames.add(lower);
    servers.push(entry);
  }

  return {
    valid: errors.length === 0 && servers.length > 0,
    servers,
    errors,
    warnings,
  };
}
