import {
  AnnaRpcError,
  DEFAULT_LOCAL_PRINCIPAL,
  evaluateRpcAccess,
  JSON_RPC_ERRORS,
  JsonRpcEnvelopeSchema,
  RpcParamSchemas,
  type JsonRpcResponse,
  type RpcAccessDecision,
  type RpcMethodName,
  type RpcParamsMap,
  type RpcPrincipal,
  type RpcResultMap,
} from "@anna/shared";

export interface RpcContext {
  clientId: string;
  /** N-P0-3: Authenticated caller principal for operation-level RBAC (defaults to `local_owner` when omitted). */
  principal?: RpcPrincipal;
}

export type RpcHandler<M extends RpcMethodName> = (
  params: RpcParamsMap[M],
  ctx: RpcContext,
) => Promise<RpcResultMap[M]> | RpcResultMap[M];

export type RpcHandlerTable = {
  [M in RpcMethodName]: RpcHandler<M>;
};

export interface RpcRouterOptions {
  /** Optional observer invoked whenever an RPC call is blocked by the RBAC permission matrix. */
  onAccessDenied?: (decision: RpcAccessDecision, ctx: RpcContext) => void;
}

export class RpcRouter {
  private readonly handlers: RpcHandlerTable;
  private readonly onAccessDenied?: (decision: RpcAccessDecision, ctx: RpcContext) => void;

  constructor(handlers: RpcHandlerTable, options?: RpcRouterOptions) {
    this.handlers = handlers;
    this.onAccessDenied = options?.onAccessDenied;
  }

  public async dispatchRaw(rawText: string, ctx: RpcContext): Promise<JsonRpcResponse> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: JSON_RPC_ERRORS.PARSE_ERROR,
          message: "Invalid JSON",
        },
      };
    }

    const env = JsonRpcEnvelopeSchema.safeParse(parsedJson);
    if (!env.success) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: JSON_RPC_ERRORS.INVALID_REQUEST,
          message: "Invalid JSON-RPC 2.0 request envelope",
          data: { annaCode: "INVALID_PARAMS", details: env.error.flatten() },
        },
      };
    }

    const { id, method, params } = env.data;
    if (!Object.hasOwn(this.handlers, method)) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: JSON_RPC_ERRORS.METHOD_NOT_FOUND,
          message: `RPC method not found: ${method}`,
          data: { annaCode: "METHOD_NOT_FOUND" },
        },
      };
    }

    const methodName = method as RpcMethodName;
    if (!ctx.principal) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: JSON_RPC_ERRORS.FORBIDDEN,
          message: `Forbidden: missing authenticated principal for '${methodName}'`,
          data: {
            annaCode: "FORBIDDEN",
            details: { method: methodName, reason: "MISSING_PRINCIPAL" },
          },
        },
      };
    }
    const principal = ctx.principal;
    const access = evaluateRpcAccess(methodName, principal);
    if (!access.allowed) {
      this.onAccessDenied?.(access, { ...ctx, principal });
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: JSON_RPC_ERRORS.FORBIDDEN,
          message: access.reason ?? `Forbidden: role '${principal.role}' cannot call '${methodName}'`,
          data: {
            annaCode: "FORBIDDEN",
            details: {
              method: methodName,
              role: access.role,
              scope: access.scope,
              tier: access.tier,
              localOnly: access.localOnly,
            },
          },
        },
      };
    }

    const schema = RpcParamSchemas[methodName];
    const validated = schema.safeParse(params ?? {});
    if (!validated.success) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: JSON_RPC_ERRORS.INVALID_PARAMS,
          message: `Invalid params for ${methodName}`,
          data: { annaCode: "INVALID_PARAMS", details: validated.error.flatten() },
        },
      };
    }

    try {
      const handler = this.handlers[methodName] as (
        p: unknown,
        c: RpcContext,
      ) => Promise<unknown> | unknown;
      const result = await handler(validated.data, { ...ctx, principal });
      return {
        jsonrpc: "2.0",
        id,
        result: result as RpcResultMap[typeof methodName],
      };
    } catch (err) {
      if (err instanceof AnnaRpcError) {
        return {
          jsonrpc: "2.0",
          id,
          error: err.toJsonRpcError(),
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: JSON_RPC_ERRORS.INTERNAL_ERROR,
          message: err instanceof Error ? err.message : String(err),
          data: { annaCode: "INTERNAL_ERROR" },
        },
      };
    }
  }
}
