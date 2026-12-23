/**
 * Embedded `anna-mcp` Server built on the official `@modelcontextprotocol/sdk`.
 * Exposes role-scoped tools over Streamable HTTP at `/mcp?st=<session_token>`.
 *
 * Performance & Memory:
 * Builds each role-scoped tool catalog (`anna` / `sub_agent`) ONCE, caches the
 * pre-serialized `tools/list` JSON schema result + compiled Zod validators, and
 * dispatches stateless JSON-RPC POST requests directly using `AsyncLocalStorage`
 * for strict per-request session isolation — eliminating the +44 MB mimalloc
 * high-water ratchet caused by per-request `new McpServer()` + Zod schema trees.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { ANNA_DAEMON_VERSION, resolveAnnaFeatureFlags, type AnnaFeatureFlags } from "@anna/shared";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  McpGatewayHealthSummary,
  McpOrchestratorBridge,
  McpRoleScope,
  McpSessionContext,
} from "./types.ts";

type CatalogScopeKey = "anna" | "sub_agent";

interface CachedToolEntry {
  schema: z.ZodTypeAny | null;
  handler: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

interface CachedScopeCatalog {
  toolsListResult: { tools: unknown[] };
  tools: Map<string, CachedToolEntry>;
}

interface JsonRpcIncomingMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const FAST_PATH_METHODS = new Set(["initialize", "ping", "tools/list", "tools/call"]);

let mcpSdkPromise: Promise<{
  McpServer: typeof import("@modelcontextprotocol/sdk/server/mcp.js").McpServer;
  WebStandardStreamableHTTPServerTransport: typeof import("@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js").WebStandardStreamableHTTPServerTransport;
  LATEST_PROTOCOL_VERSION: string;
  SUPPORTED_PROTOCOL_VERSIONS: readonly string[];
  registerAnnaGlobalTools: typeof import("./tools/anna-global.tools.ts").registerAnnaGlobalTools;
  registerSubAgentTools: typeof import("./tools/subagent-worker.tools.ts").registerSubAgentTools;
}> | null = null;

function loadMcpSdk() {
  if (!mcpSdkPromise) {
    mcpSdkPromise = Promise.all([
      import("@modelcontextprotocol/sdk/server/mcp.js"),
      import("@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"),
      import("@modelcontextprotocol/sdk/types.js"),
      import("./tools/anna-global.tools.ts"),
      import("./tools/subagent-worker.tools.ts"),
    ]).then(([mcpMod, transportMod, typesMod, annaTools, workerTools]) => ({
      McpServer: mcpMod.McpServer,
      WebStandardStreamableHTTPServerTransport:
        transportMod.WebStandardStreamableHTTPServerTransport,
      LATEST_PROTOCOL_VERSION: typesMod.LATEST_PROTOCOL_VERSION,
      SUPPORTED_PROTOCOL_VERSIONS: typesMod.SUPPORTED_PROTOCOL_VERSIONS,
      registerAnnaGlobalTools: annaTools.registerAnnaGlobalTools,
      registerSubAgentTools: workerTools.registerSubAgentTools,
    }));
  }
  return mcpSdkPromise;
}

function isFastPathMessage(msg: JsonRpcIncomingMessage): boolean {
  if (!msg || typeof msg !== "object" || typeof msg.method !== "string") return false;
  if (msg.method.startsWith("notifications/") && msg.id === undefined) return true;
  if (!FAST_PATH_METHODS.has(msg.method)) return false;
  if (msg.method === "tools/call" && msg.params && typeof msg.params === "object" && "task" in msg.params && msg.params.task) {
    return false;
  }
  return true;
}

function formatZodIssues(err: z.ZodError): string {
  return err.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
}

function toToolErrorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

export class McpGateway {
  private readonly sessions = new Map<string, McpSessionContext>();
  private readonly sessionStorage = new AsyncLocalStorage<McpSessionContext>();
  private readonly catalogCache = new Map<CatalogScopeKey, Promise<CachedScopeCatalog>>();
  private readonly featureFlags: AnnaFeatureFlags;
  private stopping = false;
  private bridge: McpOrchestratorBridge | null = null;
  private bridgeLoader: (() => Promise<McpOrchestratorBridge>) | null = null;
  private totalRequests = 0;
  private totalToolCalls = 0;
  private authFailures = 0;
  private transportErrors = 0;
  private lastActivityAt: number | null = null;
  private lastError: string | null = null;

  constructor(opts?: { featureFlags?: AnnaFeatureFlags }) {
    this.featureFlags = opts?.featureFlags ?? resolveAnnaFeatureFlags();
  }

  public setBridge(bridge: McpOrchestratorBridge): void {
    this.bridge = bridge;
  }

  public setBridgeLoader(loader: () => Promise<McpOrchestratorBridge>): void {
    this.bridgeLoader = loader;
  }

  private async ensureBridge(): Promise<McpOrchestratorBridge> {
    if (this.bridge) return this.bridge;
    if (this.bridgeLoader) {
      this.bridge = await this.bridgeLoader();
      return this.bridge;
    }
    throw new Error("McpGateway bridge not initialized");
  }

  private createDynamicBridgeProxy(): McpOrchestratorBridge {
    return new Proxy({} as McpOrchestratorBridge, {
      get: (_target, prop) => {
        if (prop === "then" || typeof prop === "symbol") return undefined;
        return (...args: unknown[]) => {
          const current = this.bridge;
          if (!current) {
            throw new Error("McpGateway bridge not initialized");
          }
          const member = (current as unknown as Record<PropertyKey, unknown>)[prop];
          if (typeof member === "function") {
            return (member as (...a: unknown[]) => unknown).apply(current, args);
          }
          return member;
        };
      },
    });
  }

  private createDynamicSessionProxy(): McpSessionContext {
    const getStore = (): McpSessionContext => {
      const store = this.sessionStorage.getStore();
      if (!store) {
        throw new Error("McpGateway session context missing during tool execution");
      }
      return store;
    };
    return new Proxy({} as McpSessionContext, {
      get: (_target, prop) => {
        if (prop === "then" || typeof prop === "symbol") return undefined;
        const store = getStore();
        return (store as unknown as Record<PropertyKey, unknown>)[prop];
      },
    });
  }

  private getScopeCatalog(scopeKey: CatalogScopeKey): Promise<CachedScopeCatalog> {
    let cached = this.catalogCache.get(scopeKey);
    if (!cached) {
      cached = this.buildScopeCatalog(scopeKey).catch((err) => {
        this.catalogCache.delete(scopeKey);
        throw err;
      });
      this.catalogCache.set(scopeKey, cached);
    }
    return cached;
  }

  private async buildScopeCatalog(scopeKey: CatalogScopeKey): Promise<CachedScopeCatalog> {
    const {
      McpServer: McpServerCtor,
      WebStandardStreamableHTTPServerTransport,
      registerAnnaGlobalTools,
      registerSubAgentTools,
    } = await loadMcpSdk();

    const server = new McpServerCtor({
      name: `anna-mcp-${scopeKey}`,
      version: ANNA_DAEMON_VERSION,
    });

    const tools = new Map<string, CachedToolEntry>();
    const origTool = server.tool.bind(server) as (...args: unknown[]) => unknown;
    // Intercept tool registrations once to cache compiled Zod validators & handlers alongside
    // the official SDK's own JSON Schema generation.
    (server as unknown as { tool: (...args: unknown[]) => unknown }).tool = (...args: unknown[]) => {
      const name = typeof args[0] === "string" ? args[0] : "";
      const cb = args[args.length - 1];
      let schema: z.ZodTypeAny | null = null;
      // Supported `server.tool(...)` overloads in our codebase:
      //   (name, desc, shape, handler) | (name, shape, handler) | (name, desc, handler) | (name, handler)
      for (let i = 1; i < args.length - 1; i++) {
        const candidate = args[i];
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
          if ("safeParseAsync" in candidate && typeof (candidate as { safeParseAsync?: unknown }).safeParseAsync === "function") {
            schema = candidate as z.ZodTypeAny;
          } else {
            schema = z.object(candidate as z.ZodRawShape);
          }
          break;
        }
      }
      if (name && typeof cb === "function") {
        tools.set(name, {
          schema,
          handler: cb as (a: Record<string, unknown>) => Promise<unknown> | unknown,
        });
      }
      return origTool(...args);
    };

    const bridgeProxy = this.createDynamicBridgeProxy();
    if (scopeKey === "anna") {
      registerAnnaGlobalTools(
        server,
        bridgeProxy,
        () => this.sessionStorage.getStore()?.projectId,
        this.featureFlags,
      );
    } else {
      registerSubAgentTools(server, this.createDynamicSessionProxy(), bridgeProxy, this.featureFlags);
    }

    // Generate the canonical `tools/list` payload ONCE via the official SDK, then discard the
    // temporary McpServer & transport so subsequent requests allocate near-zero memory.
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      const listReq = new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      const listRes = await transport.handleRequest(listReq);
      const parsed = (await listRes.json()) as { result?: { tools?: unknown[] } };
      const toolsListResult = {
        tools: Array.isArray(parsed?.result?.tools) ? parsed.result!.tools : [],
      };
      return { toolsListResult, tools };
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  }

  public get totalToolsCount(): number {
    // Stable V1 baseline = 39 active tools (33 ANNA + 6 Worker).
    // V2 additions gated by feature flags: +1 anna_forward_message (v2ForwardCard), +2 anna_memory (v2Memory: ANNA + Worker).
    return (
      39 +
      (this.featureFlags.v2ForwardCard ? 1 : 0) +
      (this.featureFlags.v2Memory ? 2 : 0)
    );
  }

  public getHealthSummary(): McpGatewayHealthSummary {
    let handshakedSessions = 0;
    for (const s of this.sessions.values()) {
      if (s.requestsCount > 0) handshakedSessions += 1;
    }
    return {
      healthy: this.bridge !== null || this.bridgeLoader !== null,
      toolsCount: this.totalToolsCount,
      activeSessions: this.sessions.size,
      handshakedSessions,
      totalRequests: this.totalRequests,
      totalToolCalls: this.totalToolCalls,
      authFailures: this.authFailures,
      transportErrors: this.transportErrors,
      lastActivityAt: this.lastActivityAt,
      lastError: this.lastError,
    };
  }

  public setStopping(stopping: boolean): void {
    this.stopping = stopping;
  }

  public isStopping(): boolean {
    return this.stopping;
  }

  public issueSessionToken(input: {
    roleScope: McpRoleScope;
    projectId?: string;
    subAgentId?: string;
  }): McpSessionContext {
    const token = randomBytes(24).toString("hex");
    const ctx: McpSessionContext = {
      token,
      roleScope: input.roleScope,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
      createdAt: Date.now(),
      requestsCount: 0,
      initializedAt: null,
      toolsListedAt: null,
      toolsListCount: 0,
      toolCallsCount: 0,
      lastSeenAt: null,
      lastError: null,
    };
    this.sessions.set(token, ctx);
    return ctx;
  }

  public revokeSessionToken(token: string): void {
    this.sessions.delete(token);
  }

  public getSession(token: string): McpSessionContext | null {
    return this.sessions.get(token) ?? null;
  }

  public async createScopedMcpServer(session: McpSessionContext): Promise<McpServer> {
    const bridge = await this.ensureBridge();
    const {
      McpServer: McpServerCtor,
      registerAnnaGlobalTools,
      registerSubAgentTools,
    } = await loadMcpSdk();
    const server = new McpServerCtor({
      name: `anna-mcp-${session.roleScope}`,
      version: ANNA_DAEMON_VERSION,
    });

    if (session.roleScope === "anna" || session.roleScope === "captain") {
      registerAnnaGlobalTools(server, bridge, session.projectId, this.featureFlags);
    } else {
      registerSubAgentTools(server, session, bridge, this.featureFlags);
    }

    return server;
  }

  private async dispatchFastPathMessage(
    msg: JsonRpcIncomingMessage,
    session: McpSessionContext,
    catalog: CachedScopeCatalog,
    latestProtocolVersion: string,
    supportedProtocolVersions: readonly string[],
  ): Promise<Record<string, unknown> | null> {
    // JSON-RPC notification (no id) — no response payload.
    if (msg.id === undefined) {
      return null;
    }

    const id = msg.id;
    switch (msg.method) {
      case "initialize": {
        const reqVersion =
          msg.params && typeof msg.params.protocolVersion === "string"
            ? msg.params.protocolVersion
            : "";
        const protocolVersion = supportedProtocolVersions.includes(reqVersion)
          ? reqVersion
          : latestProtocolVersion;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: {
                listChanged: true,
              },
            },
            serverInfo: {
              name: `anna-mcp-${session.roleScope}`,
              version: ANNA_DAEMON_VERSION,
            },
          },
        };
      }

      case "ping": {
        return { jsonrpc: "2.0", id, result: {} };
      }

      case "tools/list": {
        return { jsonrpc: "2.0", id, result: catalog.toolsListResult };
      }

      case "tools/call": {
        const toolName =
          msg.params && typeof msg.params.name === "string" ? msg.params.name : "";
        const toolArgs =
          msg.params && msg.params.arguments && typeof msg.params.arguments === "object"
            ? (msg.params.arguments as Record<string, unknown>)
            : {};
        const entry = catalog.tools.get(toolName);
        if (!entry) {
          return {
            jsonrpc: "2.0",
            id,
            result: toToolErrorResult(`MCP error -32602: Tool ${toolName} not found`),
          };
        }
        try {
          let validatedArgs: Record<string, unknown> = toolArgs;
          if (entry.schema) {
            const parsed = await entry.schema.safeParseAsync(toolArgs);
            if (!parsed.success) {
              return {
                jsonrpc: "2.0",
                id,
                result: toToolErrorResult(
                  `MCP error -32602: Input validation error: Invalid arguments for tool ${toolName}: ${formatZodIssues(parsed.error)}`,
                ),
              };
            }
            validatedArgs = (parsed.data ?? {}) as Record<string, unknown>;
          }
          const result = await entry.handler(validatedArgs);
          return { jsonrpc: "2.0", id, result };
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          return {
            jsonrpc: "2.0",
            id,
            result: toToolErrorResult(errMsg),
          };
        }
      }

      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${String(msg.method)}` },
        };
    }
  }

  public async handleHttpRequest(req: Request): Promise<Response> {
    if (this.stopping) {
      return Response.json(
        { jsonrpc: "2.0", error: { code: -32000, message: "ANNA daemon is restarting; retry shortly" } },
        { status: 503, headers: { "Retry-After": "1" } },
      );
    }
    const url = new URL(req.url);
    const st =
      url.searchParams.get("st") ??
      req.headers.get("x-anna-mcp-token") ??
      parseBearerToken(req.headers.get("authorization"));
    if (!st) {
      this.authFailures += 1;
      this.lastError = "Missing MCP session token";
      return Response.json(
        { jsonrpc: "2.0", error: { code: -32001, message: "Missing MCP session token (?st=)" } },
        { status: 401 },
      );
    }

    const session = this.sessions.get(st);
    if (!session) {
      this.authFailures += 1;
      this.lastError = "Invalid or expired MCP session token";
      return Response.json(
        { jsonrpc: "2.0", error: { code: -32001, message: "Invalid or expired MCP session token" } },
        { status: 401 },
      );
    }

    const now = Date.now();
    session.lastSeenAt = now;
    this.lastActivityAt = now;

    // Stateless Streamable HTTP compliance:
    // McpGateway answers each JSON-RPC POST synchronously (`enableJsonResponse: true`) and never
    // holds a long-lived standalone GET SSE stream. Returning 200 text/event-stream and closing it
    // in `finally` caused MCP clients (`agy acp` / `@modelcontextprotocol/sdk`) to treat the 0-byte
    // EOF as a server drop, retry until `Maximum reconnection attempts exceeded`, and drop all
    // `anna_*` tools! Per the MCP Streamable HTTP spec, `405 Method Not Allowed` cleanly signals
    // that standalone GET SSE / DELETE session teardown are not offered on this stateless endpoint.
    if (req.method !== "POST") {
      return new Response(null, {
        status: 405,
        headers: { Allow: "POST" },
      });
    }

    const bodyBuf = await req.arrayBuffer();
    let parsedBody: unknown = undefined;
    let jsonValid = false;
    if (bodyBuf.byteLength > 0) {
      try {
        parsedBody = JSON.parse(new TextDecoder().decode(bodyBuf));
        jsonValid = true;
      } catch {
        jsonValid = false;
      }
    }

    const incomingList: JsonRpcIncomingMessage[] = jsonValid
      ? (Array.isArray(parsedBody) ? parsedBody : [parsedBody])
      : [];
    session.requestsCount += 1;
    this.totalRequests += 1;
    for (const item of incomingList) {
      const m = item && typeof item === "object" && typeof item.method === "string" ? item.method : "";
      if (m === "initialize" && session.initializedAt === null) {
        session.initializedAt = now;
      } else if (m === "tools/list") {
        session.toolsListedAt = now;
        session.toolsListCount += 1;
      } else if (m === "tools/call") {
        session.toolCallsCount += 1;
        this.totalToolCalls += 1;
      }
    }

    if (
      jsonValid &&
      incomingList.length > 0 &&
      incomingList.every((m) => isFastPathMessage(m))
    ) {
      try {
        await this.ensureBridge();
        const scopeKey: CatalogScopeKey =
          session.roleScope === "anna" || session.roleScope === "captain" ? "anna" : "sub_agent";
        const [sdk, catalog] = await Promise.all([loadMcpSdk(), this.getScopeCatalog(scopeKey)]);
        const responses = await this.sessionStorage.run(session, async () => {
          const out: Array<Record<string, unknown>> = [];
          for (const msg of incomingList) {
            const resp = await this.dispatchFastPathMessage(
              msg,
              session,
              catalog,
              sdk.LATEST_PROTOCOL_VERSION,
              sdk.SUPPORTED_PROTOCOL_VERSIONS,
            );
            if (resp !== null) out.push(resp);
          }
          return out;
        });

        if (responses.length === 0) {
          return new Response(null, { status: 202 });
        }
        const payload = Array.isArray(parsedBody) ? responses : responses[0];
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.transportErrors += 1;
        this.lastError = msg;
        session.lastError = msg;
        throw err;
      }
    }

    // Fallback for uncommon MCP methods / invalid payloads: delegate to full official SDK transport.
    const headers = new Headers(req.headers);
    const accept = headers.get("accept") ?? "";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
      headers.set("accept", "application/json, text/event-stream");
    }

    const normalizedReq = new Request(req.url, {
      method: req.method,
      headers,
      body: bodyBuf,
    });

    const { WebStandardStreamableHTTPServerTransport } = await loadMcpSdk();
    const server = await this.createScopedMcpServer(session);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    await server.connect(transport);
    try {
      return await transport.handleRequest(normalizedReq);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.transportErrors += 1;
      this.lastError = msg;
      session.lastError = msg;
      throw err;
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  }
}

/** `Authorization: Bearer <token>` (used by ACP agents, which receive per-session MCP headers). */
export function parseBearerToken(header: string | null): string | null {
  if (!header) return null;
  const m = /^\s*Bearer\s+(\S+)\s*$/i.exec(header);
  return m?.[1] ?? null;
}
