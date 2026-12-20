/**
 * Normalize a relative repository path to POSIX forward slashes without leading './'.
 */
export function normalizeRepoRelPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

/**
 * Normalize a scope fence pattern:
 * - POSIX forward slashes, trimmed, no leading './' or '/'
 * - Trailing '/' directory prefixes (e.g. `apps/desktop/src/components/`) automatically
 *   expand to `apps/desktop/src/components/**`.
 */
export function normalizeScopePattern(pattern: string): string {
  const normalized = normalizeRepoRelPath(pattern.trim());
  if (!normalized) return "";
  return normalized.endsWith("/") ? `${normalized}**` : normalized;
}

/**
 * Checks changed file paths against allowed_paths glob patterns.
 * Returns the list of violating paths (empty array means 0 violations).
 */
export function evaluateScopeFence(
  changedFiles: readonly string[],
  allowedPaths: readonly string[],
): string[] {
  if (changedFiles.length === 0) return [];
  const rawPatterns = allowedPaths.length > 0 ? allowedPaths : ["**"];
  const normalizedPatterns = rawPatterns
    .map(normalizeScopePattern)
    .filter((p) => p.length > 0);
  const patterns = normalizedPatterns.length > 0 ? normalizedPatterns : ["**"];
  if (patterns.includes("**")) {
    // '**' allows everything; note '*' only matches root level, so only fast-pass '**'
    return [];
  }

  const isWin = process.platform === "win32";
  const matchers = patterns.map((pattern) => {
    const glob = new Bun.Glob(isWin ? pattern.toLowerCase() : pattern);
    return (file: string) => glob.match(isWin ? file.toLowerCase() : file);
  });

  const violations: string[] = [];
  for (const rawFile of changedFiles) {
    const file = normalizeRepoRelPath(rawFile);
    if (!file) continue;
    const isAllowed = matchers.some((isMatch) => isMatch(file));
    if (!isAllowed) {
      violations.push(file);
    }
  }
  return violations;
}

/**
 * Detects potential overlapping allowedPaths across independent parallel plan steps
 * (same-arena candidates are allowed to share allowedPaths).
 */
export function detectParallelScopeOverlaps(
  steps: ReadonlyArray<{ stepCode: string; allowedPaths: string[]; dependsOn: string[] }>,
): Array<{ stepA: string; stepB: string; sharedPatterns: string[] }> {
  const overlaps: Array<{ stepA: string; stepB: string; sharedPatterns: string[] }> = [];
  for (let i = 0; i < steps.length; i++) {
    for (let j = i + 1; j < steps.length; j++) {
      const a = steps[i]!;
      const b = steps[j]!;
      if (a.dependsOn.includes(b.stepCode) || b.dependsOn.includes(a.stepCode)) {
        continue;
      }
      const setA = new Set(a.allowedPaths.map(normalizeScopePattern).filter(Boolean));
      const shared = b.allowedPaths
        .map(normalizeScopePattern)
        .filter((p) => Boolean(p) && setA.has(p) && p !== "**");
      if (shared.length > 0) {
        overlaps.push({ stepA: a.stepCode, stepB: b.stepCode, sharedPatterns: shared });
      }
    }
  }
  return overlaps;
}
