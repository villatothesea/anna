import type { DiffFileDTO } from "@anna/shared";

const HIGH_RISK_PATH_RULES: Array<{ flag: string; pattern: RegExp }> = [
  { flag: "db_schema_or_migration", pattern: /(?:^|\/)(?:schema|sqlite|migrations?)(?:\.|\/|$)|\.sql$/i },
  { flag: "dependency_or_lockfile", pattern: /(?:^|\/)(?:package\.json|bun\.lock|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.toml|Cargo\.lock)$/i },
  { flag: "ci_or_env_config", pattern: /(?:^|\/)(?:\.env(?:\.|$)|\.github\/workflows\/|tsconfig.*\.json$|tauri\.conf\.json$)/i },
  { flag: "auth_or_security", pattern: /(?:^|\/)(?:auth|security|permission|token|secret|credential)/i },
];

const TEST_FILE_PATTERN = /(?:^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[a-z0-9]+$/i;

export function computeDiffRiskFlags(
  files: DiffFileDTO[],
  scopeViolations: string[],
): string[] {
  const flags = new Set<string>();
  if (scopeViolations.length > 0) {
    flags.add("scope_violation");
  }
  for (const file of files) {
    for (const rule of HIGH_RISK_PATH_RULES) {
      if (rule.pattern.test(file.filePath)) {
        flags.add(rule.flag);
      }
    }
    if (TEST_FILE_PATTERN.test(file.filePath) && (file.flag === "D" || file.del >= 50)) {
      flags.add("large_test_deletion");
    }
  }
  return Array.from(flags);
}

export function buildSingleFileTruncatedPatch(
  file: DiffFileDTO,
  maxPatchLines = 160,
): { patch: string; truncated: boolean; totalLines: number } {
  const cap = Math.max(1, Math.min(400, Math.floor(maxPatchLines)));
  const lines: string[] = [];
  lines.push(`--- a/${file.oldPath ?? file.filePath}`);
  lines.push(`+++ b/${file.filePath}`);
  for (const hunk of file.hunks) {
    lines.push(hunk.header);
    for (const ln of hunk.lines) {
      const content = ln.content;
      const prefix =
        content.startsWith("+") || content.startsWith("-") || content.startsWith(" ")
          ? ""
          : ln.type === "add"
            ? "+"
            : ln.type === "del"
              ? "-"
              : " ";
      lines.push(`${prefix}${content}`);
    }
  }
  const totalLines = lines.length;
  if (totalLines <= cap) {
    return { patch: lines.join("\n"), truncated: false, totalLines };
  }
  const kept = lines.slice(0, cap);
  kept.push(`... [truncated ${totalLines - cap} more lines; read worktreePath/${file.filePath} directly if needed]`);
  return { patch: kept.join("\n"), truncated: true, totalLines };
}
