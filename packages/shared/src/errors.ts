export const JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  // ANNA domain range (-32000 .. -32099)
  APP_ERROR: -32000,
  UNAUTHORIZED: -32001,
  NOT_FOUND: -32002,
  CONFLICT: -32003,
  BREAKER_ACTIVE: -32004,
  SCOPE_VIOLATION: -32005,
  WORKTREE_LOCKED: -32006,
  MERGE_FAILED: -32007,
  TAKEOVER_REQUIRED: -32008,
  CLI_UNAVAILABLE: -32009,
  BUDGET_EXCEEDED: -32010,
  FORBIDDEN: -32011,
} as const;

export type AnnaErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "INVALID_PARAMS"
  | "METHOD_NOT_FOUND"
  | "NOT_FOUND"
  | "PROJECT_NOT_FOUND"
  | "WORKER_NOT_FOUND"
  | "AMBIGUOUS_WORKER_CODE"
  | "INVALID_WORKER_STATE"
  | "CONFLICT"
  | "BREAKER_ACTIVE"
  | "SCOPE_VIOLATION"
  | "WORKTREE_LOCKED"
  | "WORKTREE_REQUIRED"
  | "MERGE_LOCK_BUSY"
  | "MERGE_CONFLICT"
  | "MERGE_VERIFY_FAILED"
  | "VERIFY_FAILED"
  | "TAKEOVER_REQUIRED"
  | "CLI_UNAVAILABLE"
  | "BUDGET_EXCEEDED"
  | "ALREADY_MERGED"
  | "UNRESOLVED_ANNOTATIONS"
  | "ARTIFACT_VERIFICATION_FAILED"
  | "TEAM_MEMBER_APPROVAL_REQUIRED"
  | "INTERNAL_ERROR";

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: {
    annaCode?: AnnaErrorCode;
    details?: unknown;
  };
}

export class AnnaRpcError extends Error {
  public readonly rpcCode: number;
  public readonly annaCode: AnnaErrorCode;
  public readonly details?: unknown;

  constructor(
    annaCode: AnnaErrorCode,
    message: string,
    rpcCode: number = JSON_RPC_ERRORS.APP_ERROR,
    details?: unknown,
  ) {
    super(message);
    this.name = "AnnaRpcError";
    this.annaCode = annaCode;
    this.rpcCode = rpcCode;
    this.details = details;
  }

  toJsonRpcError(): JsonRpcErrorObject {
    return {
      code: this.rpcCode,
      message: this.message,
      data: {
        annaCode: this.annaCode,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}
