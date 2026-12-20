/**
 * Static 120FPS & Low-Memory Perf Guardrails CLI for `apps/desktop/src/**` (C-050 / C-054).
 *
 * Usage:
 *   bun run scripts/check-desktop-perf-guardrails.ts
 *   bun run verify:desktop-guardrails
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  scanSourceTextForGuardrails,
  type PerfGuardrailViolation,
} from "./lib/desktop-perf-guardrails-core";

export interface PerfGuardrailReport {
  scannedFiles: number;
  violations: PerfGuardrailViolation[];
  counts: {
    rafByFile: Record<string, number>;
    roundedClipByFile: Record<string, number>;
    keepAliveByFile: Record<string, string[]>;
  };
}

function walkSourceFiles(rootDir: string): string[] {
  const out: string[] = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) stack.push(full);
      else if (/\.(ts|tsx)$/.test(entry) && !/\.(test|fixture)\.(ts|tsx)$/.test(entry)) {
        out.push(full);
      }
    }
  }
  return out.sort();
}

export function scanDesktopPerfGuardrails(repoRoot: string): PerfGuardrailReport {
  const srcRoot = resolve(repoRoot, "apps/desktop/src");
  const files = walkSourceFiles(srcRoot);
  const violations: PerfGuardrailViolation[] = [];
  const rafByFile: Record<string, number> = {};
  const roundedClipByFile: Record<string, number> = {};
  const keepAliveByFile: Record<string, string[]> = {};

  for (const file of files) {
    const rel = relative(repoRoot, file).replace(/\\/g, "/");
    const res = scanSourceTextForGuardrails(rel, readFileSync(file, "utf8"));
    if (res.rafCount > 0) rafByFile[rel] = res.rafCount;
    if (res.roundedClipCount > 0) roundedClipByFile[rel] = res.roundedClipCount;
    if (res.keepAliveIds.length > 0) keepAliveByFile[rel] = res.keepAliveIds;
    violations.push(...res.violations);
  }

  return { scannedFiles: files.length, violations, counts: { rafByFile, roundedClipByFile, keepAliveByFile } };
}

if (import.meta.main) {
  const repoRoot = resolve(import.meta.dir, "..");
  const report = scanDesktopPerfGuardrails(repoRoot);
  if (process.argv.includes("--dump-baseline")) {
    console.log(JSON.stringify(report.counts, null, 2));
    process.exit(0);
  }
  if (report.violations.length > 0) {
    console.error(`[desktop-perf-guardrails] FAILED: ${report.violations.length} violation(s):`);
    for (const v of report.violations) {
      console.error(`  - [${v.rule}] ${v.file}:${v.line} — ${v.detail}`);
    }
    process.exit(1);
  }
  console.log(`[desktop-perf-guardrails] OK: scanned ${report.scannedFiles} files, 0 guardrail violations.`);
}
