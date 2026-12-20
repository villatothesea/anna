/**
 * O-P0-1: High-risk operation preview analyzer & external action URL guard.
 *
 * Inspects shell commands and ACP tool calls to produce a structured `DecisionRiskPreviewDTO`
 * (blast radius, target paths, reversibility, explicit risk reasons) and validates
 * `external_link` URLs against unsafe schemes (`javascript:`, `file:`, `data:`, etc.).
 */
import {
  AnnaRpcError,
  JSON_RPC_ERRORS,
  type DecisionRiskLevel,
  type DecisionRiskPreviewDTO,
} from "@anna/shared";

const RISK_ORDER: Record<DecisionRiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export function maxRiskLevel(a: DecisionRiskLevel, b: DecisionRiskLevel): DecisionRiskLevel {
  return RISK_ORDER[a] >= RISK_ORDER[b] ? a : b;
}

/**
 * Validates an external URL for `actionKind === "external_link"`.
 * Strictly permits `http://` and `https://` URLs only.
 */
export function validateExternalActionUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      "externalUrl cannot be empty",
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Invalid externalUrl: ${trimmed}`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Unsupported externalUrl protocol '${parsed.protocol}' (only http:// and https:// are allowed)`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  return parsed.toString();
}

interface RiskRule {
  regex: RegExp;
  level: DecisionRiskLevel;
  reversible: boolean;
  reason: string;
  blastRadius: string;
}

const HIGH_RISK_RULES: readonly RiskRule[] = [
  {
    regex:
      /(?:\brm\s+-[a-zA-Z]*r[a-zA-Z]*f\b|\brm\s+-[a-zA-Z]*f[a-zA-Z]*r\b|\bRemove-Item\b[^\n]*-Recurse[^\n]*-Force|\bdel\s+\/[fFsSqQ]{2,}|\brmdir\s+\/[sS]\b)/i,
    level: "critical",
    reversible: false,
    reason: "递归强制删除文件/目录，操作不可逆",
    blastRadius: "文件系统（递归删除）",
  },
  {
    regex: /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|\s-f\b)/i,
    level: "critical",
    reversible: false,
    reason: "Git 强制推送会重写远端提交历史",
    blastRadius: "远端 Git 分支历史",
  },
  {
    regex: /\bgit\s+(?:reset\s+--hard|clean\s+-[a-zA-Z]*f|branch\s+-D)\b/i,
    level: "high",
    reversible: false,
    reason: "Git 破坏性重置/清理会永久丢弃未提交改动或分支",
    blastRadius: "本地 Git 工作区/分支",
  },
  {
    regex: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i,
    level: "critical",
    reversible: false,
    reason: "数据库删表/删库/清空指令，数据无法直接回滚",
    blastRadius: "数据库表结构与存量数据",
  },
  {
    regex: /\bDELETE\s+FROM\s+[a-zA-Z0-9_."`[\]]+\s*(?:;|$)/i,
    level: "critical",
    reversible: false,
    reason: "无 WHERE 条件的全表 DELETE 操作",
    blastRadius: "数据库整表数据",
  },
  {
    regex:
      /(?:\b(?:curl|wget|Invoke-WebRequest|iwr)\b[^\n|]{0,200}\|\s*(?:sh|bash|zsh|pwsh|powershell|iex)\b|\bInvoke-Expression\b|\biex\s*\()/i,
    level: "critical",
    reversible: false,
    reason: "直接从网络拉取并管道执行远程脚本",
    blastRadius: "本机完整执行环境与凭据",
  },
  {
    regex: /\b(?:sudo|chmod\s+777|reg\s+delete|format\s+[a-zA-Z]:|mkfs\.|dd\s+if=|taskkill\s+\/[fF])\b/i,
    level: "high",
    reversible: false,
    reason: "涉及提权、系统注册表/磁盘/强杀进程等高危系统操作",
    blastRadius: "宿主机系统环境",
  },
  {
    regex: /(?:^|[\s"'/\\])(?:\.env(?:\.local|\.production)?|id_rsa|id_ed25519|\.ssh[/\\]|credentials\.json|service[-_]?account[^\s]*\.json)(?:$|[\s"'])/i,
    level: "high",
    reversible: true,
    reason: "访问或修改敏感密钥/凭据文件",
    blastRadius: "敏感凭据与账号安全",
  },
];

function extractTargetPaths(command: string | null | undefined, rawToolInput?: unknown): string[] {
  const paths = new Set<string>();
  if (rawToolInput && typeof rawToolInput === "object") {
    const obj = rawToolInput as Record<string, unknown>;
    for (const key of ["path", "filePath", "file_path", "targetPath", "cwd", "Path", "Target"]) {
      const v = obj[key];
      if (typeof v === "string" && v.trim()) paths.add(v.trim());
    }
    if (Array.isArray(obj.paths)) {
      for (const p of obj.paths) {
        if (typeof p === "string" && p.trim()) paths.add(p.trim());
      }
    }
  }
  if (command) {
    // Capture quoted or unquoted path-like tokens
    for (const m of command.matchAll(/(?:[A-Za-z]:\\[^\s"']+|(?:~|\.{1,2})?\/[^\s"']+|[\w.-]+\/[\w./-]+)/g)) {
      const token = m[0].replace(/[;,)]+$/, "");
      if (token.length >= 2 && !/^https?:\/\//i.test(token)) {
        paths.add(token);
      }
      if (paths.size >= 8) break;
    }
  }
  return Array.from(paths).slice(0, 8);
}

/**
 * Extracts a concise command string and raw input payload from an ACP `toolCall` object.
 */
export function extractCommandPreviewFromToolCall(
  toolCall: Record<string, unknown> | null | undefined,
): { commandPreview?: string; rawInput?: unknown } {
  if (!toolCall || typeof toolCall !== "object") return {};
  const rawInput = toolCall.rawInput ?? toolCall.input ?? toolCall.arguments ?? toolCall.params;
  if (typeof rawInput === "string" && rawInput.trim()) {
    return { commandPreview: rawInput.trim().slice(0, 600), rawInput };
  }
  if (rawInput && typeof rawInput === "object") {
    const obj = rawInput as Record<string, unknown>;
    for (const key of ["command", "CommandLine", "cmd", "script", "shellCommand", "sql"]) {
      const val = obj[key];
      if (typeof val === "string" && val.trim()) {
        return { commandPreview: val.trim().slice(0, 600), rawInput };
      }
    }
    const pathVal = obj.path ?? obj.filePath ?? obj.file_path ?? obj.Path;
    if (typeof pathVal === "string" && pathVal.trim()) {
      const title = typeof toolCall.title === "string" ? toolCall.title : "tool";
      return { commandPreview: `${title}: ${pathVal.trim()}`.slice(0, 600), rawInput };
    }
  }
  if (typeof toolCall.title === "string" && toolCall.title.trim()) {
    return { commandPreview: toolCall.title.trim().slice(0, 300), rawInput };
  }
  return { rawInput };
}

export interface HighRiskAnalysisResult {
  recommendedRiskLevel: DecisionRiskLevel;
  hasHighRiskSignals: boolean;
  preview: DecisionRiskPreviewDTO;
}

/**
 * Analyzes a command / tool call and merges with any caller-provided risk preview.
 */
export function analyzeHighRiskOperation(input: {
  title?: string | null;
  description?: string | null;
  commandPreview?: string | null;
  rawToolInput?: unknown;
  existingPreview?: DecisionRiskPreviewDTO | null;
}): HighRiskAnalysisResult {
  const command =
    input.existingPreview?.command?.trim() ||
    input.commandPreview?.trim() ||
    null;
  const corpus = [command ?? "", input.title ?? "", input.description ?? ""].join("\n");

  let level: DecisionRiskLevel = "medium";
  let reversible: boolean | undefined = input.existingPreview?.reversible;
  const reasons = new Set<string>(input.existingPreview?.riskReasons ?? []);
  const blastRadii = new Set<string>(
    input.existingPreview?.blastRadius ? [input.existingPreview.blastRadius] : [],
  );
  let hasHighRiskSignals = false;

  for (const rule of HIGH_RISK_RULES) {
    if (rule.regex.test(corpus)) {
      hasHighRiskSignals = true;
      level = maxRiskLevel(level, rule.level);
      if (!rule.reversible) reversible = false;
      reasons.add(rule.reason);
      blastRadii.add(rule.blastRadius);
    }
  }

  const targetPaths = Array.from(
    new Set([
      ...(input.existingPreview?.targetPaths ?? []),
      ...extractTargetPaths(command, input.rawToolInput),
    ]),
  ).slice(0, 8);

  const preview: DecisionRiskPreviewDTO = {
    ...(command ? { command } : {}),
    ...(targetPaths.length > 0 ? { targetPaths } : {}),
    ...(blastRadii.size > 0 ? { blastRadius: Array.from(blastRadii).join(" / ") } : {}),
    ...(reversible !== undefined ? { reversible } : {}),
    ...(reasons.size > 0 ? { riskReasons: Array.from(reasons) } : {}),
    ...(input.existingPreview?.dryRunOutput ? { dryRunOutput: input.existingPreview.dryRunOutput } : {}),
  };

  return {
    recommendedRiskLevel: level,
    hasHighRiskSignals,
    preview,
  };
}
