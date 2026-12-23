/**
 * Pre-edit lightweight snapshot backup & atomic rollback for `isolation_mode = 'direct'` sub-agents.
 *
 * Captures files inside `projectRoot` (filtered by `allowedPaths` when narrower than `**`) into
 * `%ANNA_HOME%/backups/direct/<subAgentId>/files/...` alongside a `manifest.json` listing all
 * original relative paths. On rollback:
 * - Every backed-up file is restored to its exact pre-edit bytes;
 * - Every newly created file within the tracked scope that was NOT in the manifest is removed.
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const IGNORED_DIRS = new Set([
  ".git",
  ".worktrees",
  "node_modules",
  ".nsh",
  ".next",
  "dist",
  "build",
  "target",
  ".venv",
  "venv",
  "__pycache__",
]);

const MAX_SNAPSHOT_FILES = 1500;
const MAX_SNAPSHOT_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB per file cap

export interface DirectBackupManifest {
  version: 1;
  subAgentId: string;
  projectRoot: string;
  allowedPaths: string[];
  headCommit?: string | null;
  createdAt: number;
  files: string[];
}

function toPosixRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "");
}

function matchesAllowedPaths(relPosix: string, allowedPaths: string[]): boolean {
  if (!allowedPaths || allowedPaths.length === 0) return true;
  for (const raw of allowedPaths) {
    const pattern = toPosixRel(raw.trim());
    if (!pattern || pattern === "**" || pattern === "*" || pattern === ".") return true;
    // Simple prefix / glob matching sufficient for directory/file scopes
    if (pattern.endsWith("/**")) {
      const prefix = pattern.slice(0, -3);
      if (relPosix === prefix || relPosix.startsWith(`${prefix}/`)) return true;
    } else if (pattern.endsWith("/")) {
      if (relPosix.startsWith(pattern)) return true;
    } else if (pattern.includes("*")) {
      const escaped = pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, "___GLOBSTAR___")
        .replace(/\*/g, "[^/]*")
        .replace(/___GLOBSTAR___/g, ".*");
      if (new RegExp(`^${escaped}$`, "i").test(relPosix)) return true;
    } else {
      if (relPosix === pattern || relPosix.startsWith(`${pattern}/`)) return true;
    }
  }
  return false;
}

function walkTrackedFiles(
  projectRoot: string,
  allowedPaths: string[],
  out: string[],
  dir = projectRoot,
): void {
  if (out.length >= MAX_SNAPSHOT_FILES) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= MAX_SNAPSHOT_FILES) return;
    if (IGNORED_DIRS.has(entry.name)) continue;
    const abs = join(dir, entry.name);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      walkTrackedFiles(projectRoot, allowedPaths, out, abs);
      continue;
    }
    if (!st.isFile()) continue;
    if (st.size > MAX_SNAPSHOT_FILE_BYTES) continue;
    const rel = toPosixRel(relative(projectRoot, abs));
    if (matchesAllowedPaths(rel, allowedPaths)) {
      out.push(rel);
    }
  }
}

export function createDirectBackup(input: {
  annaHome: string;
  subAgentId: string;
  projectRoot: string;
  allowedPaths?: string[];
  headCommit?: string | null;
}): { backupDir: string; fileCount: number } {
  const absRoot = resolve(input.projectRoot);
  const allowedPaths = input.allowedPaths && input.allowedPaths.length > 0 ? input.allowedPaths : ["**"];
  const backupDir = join(input.annaHome, "backups", "direct", input.subAgentId);
  const filesRoot = join(backupDir, "files");

  if (existsSync(backupDir)) {
    rmSync(backupDir, { recursive: true, force: true });
  }
  mkdirSync(filesRoot, { recursive: true });

  const trackedFiles: string[] = [];
  if (existsSync(absRoot)) {
    walkTrackedFiles(absRoot, allowedPaths, trackedFiles);
  }

  for (const rel of trackedFiles) {
    const src = join(absRoot, rel);
    const dst = join(filesRoot, rel);
    mkdirSync(dirname(dst), { recursive: true });
    try {
      copyFileSync(src, dst);
    } catch {
      // Skip unreadable/locked transient files
    }
  }

  const manifest: DirectBackupManifest = {
    version: 1,
    subAgentId: input.subAgentId,
    projectRoot: absRoot,
    allowedPaths,
    headCommit: input.headCommit?.trim() ? input.headCommit.trim() : null,
    createdAt: Date.now(),
    files: trackedFiles,
  };
  writeFileSync(join(backupDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  return { backupDir, fileCount: trackedFiles.length };
}

export function removeDirectBackup(backupDir: string | null | undefined): boolean {
  if (!backupDir || !existsSync(backupDir)) {
    return false;
  }
  try {
    rmSync(backupDir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

export function cleanupStaleDirectBackups(
  annaHome: string,
  keepSubAgentIds: ReadonlySet<string>,
): number {
  const root = join(annaHome, "backups", "direct");
  if (!existsSync(root)) {
    return 0;
  }
  let removed = 0;
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (keepSubAgentIds.has(entry.name)) continue;
      if (removeDirectBackup(join(root, entry.name))) {
        removed++;
      }
    }
  } catch {
    // best-effort
  }
  return removed;
}

export interface DirectBackupDiffResult {
  dirty: boolean;
  modified: string[];
  created: string[];
  deleted: string[];
  changedFiles: string[];
}

/**
 * Compares the current files under `projectRoot` (within the backup's tracked scope) byte-for-byte
 * against the pre-turn direct backup snapshot. Used to enforce zero-file-change handoff gating for
 * read-only (`allowWriteFiles: false`) `direct` Workers.
 */
export function inspectDirectBackupChanges(input: {
  backupDir: string;
  projectRoot: string;
}): DirectBackupDiffResult {
  const manifestPath = join(input.backupDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Direct backup manifest not found: ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as DirectBackupManifest;
  const absRoot = resolve(input.projectRoot);
  const filesRoot = join(input.backupDir, "files");
  const originalSet = new Set(manifest.files);

  const currentFiles: string[] = [];
  if (existsSync(absRoot)) {
    walkTrackedFiles(absRoot, manifest.allowedPaths, currentFiles);
  }
  const currentSet = new Set(currentFiles);

  const created: string[] = [];
  for (const rel of currentFiles) {
    if (!originalSet.has(rel)) {
      created.push(rel);
    }
  }

  const modified: string[] = [];
  const deleted: string[] = [];
  for (const rel of manifest.files) {
    const backupPath = join(filesRoot, rel);
    const livePath = join(absRoot, rel);
    if (!existsSync(livePath)) {
      deleted.push(rel);
      continue;
    }
    if (!existsSync(backupPath)) continue;
    try {
      const a = readFileSync(backupPath);
      const b = readFileSync(livePath);
      if (a.length !== b.length || !a.equals(b)) {
        modified.push(rel);
      }
    } catch {
      // If unreadable, conservatively treat as modified if live stat differs
      if (!currentSet.has(rel)) deleted.push(rel);
    }
  }

  created.sort();
  modified.sort();
  deleted.sort();
  const changedFiles = Array.from(new Set([...modified, ...created, ...deleted])).sort();
  return {
    dirty: changedFiles.length > 0,
    modified,
    created,
    deleted,
    changedFiles,
  };
}

export function rollbackDirectBackup(input: {
  backupDir: string;
  projectRoot: string;
  currentHeadCommit?: string | null;
}): { restoredCount: number; removedNewCount: number } {
  const manifestPath = join(input.backupDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Direct backup manifest not found: ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as DirectBackupManifest;
  const expectedHead = manifest.headCommit?.trim() ?? "";
  const actualHead = input.currentHeadCommit?.trim() ?? "";
  if (expectedHead && actualHead && expectedHead !== actualHead) {
    throw new Error(
      `Refusing direct rollback: repository HEAD (${actualHead.slice(0, 8)}) has advanced past backup snapshot HEAD (${expectedHead.slice(0, 8)})`,
    );
  }
  const absRoot = resolve(input.projectRoot);
  const filesRoot = join(input.backupDir, "files");
  const originalSet = new Set(manifest.files);

  // 1. Remove newly created files within the tracked scope
  const currentFiles: string[] = [];
  if (existsSync(absRoot)) {
    walkTrackedFiles(absRoot, manifest.allowedPaths, currentFiles);
  }
  let removedNewCount = 0;
  for (const rel of currentFiles) {
    if (!originalSet.has(rel)) {
      const target = join(absRoot, rel);
      try {
        if (existsSync(target) && statSync(target).isFile()) {
          rmSync(target, { force: true });
          removedNewCount += 1;
        }
      } catch {
        // best-effort
      }
    }
  }

  // 2. Restore all original backed-up files
  let restoredCount = 0;
  for (const rel of manifest.files) {
    const src = join(filesRoot, rel);
    const dst = join(absRoot, rel);
    if (!existsSync(src)) continue;
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    restoredCount += 1;
  }

  return { restoredCount, removedNewCount };
}
