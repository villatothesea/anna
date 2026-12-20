import { AnnaRpcError } from "@anna/shared";

export type McpToolErrorCode =
  | "PROJECT_NOT_FOUND"
  | "WORKER_NOT_FOUND"
  | "AMBIGUOUS_WORKER_CODE"
  | "INVALID_WORKER_STATE"
  | "MERGE_LOCK_BUSY"
  | "MERGE_CONFLICT"
  | "VERIFY_FAILED"
  | "BUDGET_EXCEEDED"
  | "WORKTREE_REQUIRED"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "TEAM_MEMBER_APPROVAL_REQUIRED"
  | "INVALID_PARAMS"
  | "INTERNAL_ERROR";

export class McpToolError extends Error {
  public readonly errorCode: McpToolErrorCode;
  public readonly hint?: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    errorCode: McpToolErrorCode,
    message: string,
    opts?: { hint?: string; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = "McpToolError";
    this.errorCode = errorCode;
    this.hint = opts?.hint;
    this.details = opts?.details;
  }
}

export function mapRpcErrorToMcpCode(err: AnnaRpcError): McpToolErrorCode {
  switch (err.annaCode) {
    case "PROJECT_NOT_FOUND":
      return "PROJECT_NOT_FOUND";
    case "WORKER_NOT_FOUND":
      return "WORKER_NOT_FOUND";
    case "AMBIGUOUS_WORKER_CODE":
      return "AMBIGUOUS_WORKER_CODE";
    case "INVALID_WORKER_STATE":
    case "ALREADY_MERGED":
    case "TAKEOVER_REQUIRED":
      return "INVALID_WORKER_STATE";
    case "MERGE_LOCK_BUSY":
      return "MERGE_LOCK_BUSY";
    case "MERGE_CONFLICT":
      return "MERGE_CONFLICT";
    case "MERGE_VERIFY_FAILED":
    case "VERIFY_FAILED":
      return "VERIFY_FAILED";
    case "BUDGET_EXCEEDED":
    case "BREAKER_ACTIVE":
      return "BUDGET_EXCEEDED";
    case "WORKTREE_REQUIRED":
      return "WORKTREE_REQUIRED";
    case "INVALID_PARAMS":
      return "INVALID_PARAMS";
    case "FORBIDDEN":
      return "FORBIDDEN";
    case "TEAM_MEMBER_APPROVAL_REQUIRED":
      return "TEAM_MEMBER_APPROVAL_REQUIRED";
    case "NOT_FOUND":
      return /project/i.test(err.message) ? "PROJECT_NOT_FOUND" : "WORKER_NOT_FOUND";
    case "CONFLICT":
      return "INVALID_WORKER_STATE";
    default:
      return "INTERNAL_ERROR";
  }
}

export function formatMcpErrorResult(err: unknown) {
  let errorCode: McpToolErrorCode = "INTERNAL_ERROR";
  let message = err instanceof Error ? err.message : String(err);
  let hint: string | undefined;
  let details: Record<string, unknown> | undefined;

  if (err instanceof McpToolError) {
    errorCode = err.errorCode;
    message = err.message;
    hint = err.hint;
    details = err.details;
  } else if (err instanceof AnnaRpcError) {
    errorCode = mapRpcErrorToMcpCode(err);
    message = err.message;
    if (err.details && typeof err.details === "object" && !Array.isArray(err.details)) {
      details = err.details as Record<string, unknown>;
    }
  }

  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            ok: false,
            errorCode,
            message,
            ...(hint ? { hint } : {}),
            ...(details ? { details } : {}),
          },
          null,
          2,
        ),
      },
    ],
  };
}

export function mcpTextResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

export async function runMcpToolHandler<T>(fn: () => Promise<T>) {
  try {
    const res = await fn();
    return mcpTextResult(res);
  } catch (err) {
    return formatMcpErrorResult(err);
  }
}
