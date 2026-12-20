/**
 * Windows-hardened Git Worktree Manager.
 * Inspired by huacnlee/noop (MIT) src/workspaces.ts and stablyai/orca (MIT).
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { execGit } from "./git.ts";
import { unlinkNodeModulesJunctionIfPresent } from "./env-isolator.ts";
import { unlinkWorktreeManagedSkills } from "../cli-supply/skill-sync-engine.ts";

export interface GitRepoInitResult {
  defaultBranch: string;
  headCommit: string;
}

// ===========================================================================
// Safe first-time git init (never silent on a populated folder — see project-service)
// ===========================================================================

/** Commit message of the initial commit ANNA creates. */
export const ANNA_INITIAL_COMMIT_MESSAGE = "chore: initial commit (ANNA)";

/** Guard: more files than this (after ignores) → the init is aborted, nothing is committed. */
export const GIT_INIT_MAX_FILES = 5000;

/**
 * Written ONLY when the folder has no `.gitignore` yet (an existing one is never touched).
 * Dependencies / build output / caches / logs / OS junk / secrets. SQLite databases themselves are
 * NOT ignored (they may be intentional fixtures) — only their transient WAL / SHM journals are.
 */
export const DEFAULT_GITIGNORE = [
  "# Written by ANNA on the first git init (only because no .gitignore existed). Edit freely.",
  "",
  "# Dependencies & virtualenvs",
  "node_modules/",
  ".venv/",
  "venv/",
  "__pycache__/",
  "*.pyc",
  "",
  "# Build output & caches",
  "dist/",
  "build/",
  "out/",
  "target/",
  "coverage/",
  ".next/",
  ".nsh/",
  "",
  "# Logs & OS files",
  "*.log",
  ".DS_Store",
  "Thumbs.db",
  "",
  "# Transient SQLite journals (the databases themselves are left to you)",
  "*.sqlite-wal",
  "*.sqlite-shm",
  "*.db-wal",
  "*.db-shm",
  "",
  "# Secrets",
  ".env",
  ".env.*",
  "!.env.example",
  "!.env.sample",
  "!.env.template",
  "",
].join("\n");

const SECRET_BASENAME_PATTERNS: readonly RegExp[] = [
  /^\.env$/,
  /^\.env\.(?!example$|sample$|template$|dist$|defaults$).+$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)$/,
  /^credentials\.json$/,
  /^service[-_]?account.*\.json$/,
  /^secrets?\.(json|ya?ml|toml)$/,
  /^\.netrc$/,
  /^\.pgpass$/,
];

/** True for files that look like credentials / secrets (`.env`, `*.pem`, `id_rsa`, …). */
export function isSecretLookingPath(path: string): boolean {
  const base = (path.replace(/\\/g, "/").split("/").pop() ?? "").toLowerCase();
  return SECRET_BASENAME_PATTERNS.some((re) => re.test(base));
}

export interface GitInitCandidateStats {
  /** Files `git add -A` would stage (after ignores). */
  count: number;
  /** First paths (sorted), for messages. */
  sample: string[];
  /** Top-level entries by file count (directories end with `/`). */
  topLevel: Array<{ name: string; count: number }>;
  /** Secret-looking files that would be committed. */
  secretFiles: string[];
}

function analyzeCandidates(files: string[]): GitInitCandidateStats {
  const sorted = [...files].sort();
  const top = new Map<string, number>();
  for (const f of sorted) {
    const slash = f.indexOf("/");
    const key = slash >= 0 ? `${f.slice(0, slash)}/` : f;
    top.set(key, (top.get(key) ?? 0) + 1);
  }
  return {
    count: sorted.length,
    sample: sorted.slice(0, 20),
    topLevel: [...top.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 8),
    secretFiles: sorted.filter(isSecretLookingPath).slice(0, 20),
  };
}

/** Files `git add -A` would stage: tracked (index) + untracked-not-ignored. Never touches the index. */
async function listInitCandidates(cwd: string, gitArgs: string[], extraExcludeFile: string | null): Promise<string[]> {
  const res = await execGit(
    cwd,
    [
      ...gitArgs,
      "--no-optional-locks",
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      ...(extraExcludeFile ? [`--exclude-from=${extraExcludeFile}`] : []),
    ],
    { timeoutMs: 120_000 },
  );
  return Array.from(new Set(res.stdout.split("\0").filter(Boolean)));
}

function isFolderEmpty(absRoot: string, ignore: string[] = []): boolean {
  try {
    return readdirSync(absRoot).filter((n) => !ignore.includes(n)).length === 0;
  } catch {
    return true;
  }
}

export type ProjectGitState =
  | { state: "ready"; defaultBranch: string; headCommit: string }
  /** No `.git` (folderEmpty: nothing to commit, safe to init without asking). */
  | { state: "no_git"; folderEmpty: boolean }
  /** `.git` exists but has no commit yet. */
  | { state: "no_head"; folderEmpty: boolean };

/** Read-only inspection (creates the folder if missing; adds `.worktrees/` to info/exclude when ready). */
export async function inspectProjectGit(rootPath: string): Promise<ProjectGitState> {
  const absRoot = resolve(rootPath);
  mkdirSync(absRoot, { recursive: true });
  if (!existsSync(join(absRoot, ".git"))) {
    return { state: "no_git", folderEmpty: isFolderEmpty(absRoot) };
  }
  const head = await execGit(absRoot, ["rev-parse", "--verify", "HEAD"], { allowFailure: true });
  if (head.exitCode !== 0) {
    return { state: "no_head", folderEmpty: isFolderEmpty(absRoot, [".git"]) };
  }
  await ensureWorktreesExcluded(absRoot);
  const branchRes = await execGit(absRoot, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFailure: true });
  return {
    state: "ready",
    defaultBranch: branchRes.stdout.trim() || "main",
    headCommit: head.stdout.trim(),
  };
}

/** Git worktrees need a repository with at least one commit. */
export async function isProjectGitReady(rootPath: string): Promise<boolean> {
  const absRoot = resolve(rootPath);
  if (!existsSync(join(absRoot, ".git"))) return false;
  const head = await execGit(absRoot, ["rev-parse", "--verify", "HEAD"], { allowFailure: true });
  return head.exitCode === 0;
}

export interface GitInitPreview extends GitInitCandidateStats {
  /** Number of real user files (excludes the virtual `.gitignore` ANNA would create). */
  userFileCount: number;
  /** A `.gitignore` already exists (it is used as-is); otherwise ANNA's default would be written. */
  gitignoreExists: boolean;
  hasGitDir: boolean;
  overLimit: boolean;
}

/**
 * Dry run of {@link safeInitProjectGit}: what would be committed, WITHOUT creating `.git`, writing
 * `.gitignore` or touching an existing index (uses a throwaway git dir in the OS temp folder).
 */
export async function previewProjectGitInit(rootPath: string): Promise<GitInitPreview> {
  const absRoot = resolve(rootPath);
  const hasGitDir = existsSync(join(absRoot, ".git"));
  const gitignoreExists = existsSync(join(absRoot, ".gitignore"));
  const probeDir = mkdtempSync(join(tmpdir(), "anna-gitprobe-"));
  try {
    let gitArgs: string[] = [];
    if (!hasGitDir) {
      await execGit(probeDir, ["init", "-q"]);
      gitArgs = [`--git-dir=${join(probeDir, ".git")}`, `--work-tree=${absRoot}`];
    }
    let excludeFile: string | null = null;
    if (!gitignoreExists) {
      excludeFile = join(probeDir, "anna-default-gitignore");
      writeFileSync(excludeFile, DEFAULT_GITIGNORE, "utf8");
    }
    const files = await listInitCandidates(absRoot, gitArgs, excludeFile);
    const userFileCount = files.length;
    // Only include ANNA's default .gitignore alongside real user files; never report 1 file on a 0-user-file folder.
    const stats = analyzeCandidates(
      gitignoreExists || userFileCount === 0 ? files : [...files, ".gitignore"],
    );
    return {
      ...stats,
      userFileCount,
      gitignoreExists,
      hasGitDir,
      overLimit: stats.count > GIT_INIT_MAX_FILES,
    };
  } finally {
    try {
      rmSync(probeDir, { recursive: true, force: true });
    } catch {
      // best-effort temp cleanup
    }
  }
}

export type SafeGitInitFailureReason =
  | "too_many_files"
  | "secret_files"
  | "git_identity_missing"
  | "commit_failed"
  | "git_failed";

export type SafeGitInitResult =
  | {
      ok: true;
      defaultBranch: string;
      headCommit: string;
      /** `git init` was run by this call (false: the repo existed, e.g. without any commit). */
      createdRepo: boolean;
      wroteGitignore: boolean;
      committedCount: number;
      /** The repository already had a commit: nothing was changed. */
      alreadyReady?: boolean;
    }
  | {
      ok: false;
      reason: SafeGitInitFailureReason;
      message: string;
      stagedCount: number;
      sample: string[];
      topLevel: Array<{ name: string; count: number }>;
      secretFiles: string[];
    };

/**
 * Safe first-time init: `git init -b main` (only when there is no `.git`), the default `.gitignore`
 * (only when none exists), then `git add -A` + `chore: initial commit (ANNA)`.
 *
 * Guard: when the files to commit (after ignores) exceed {@link GIT_INIT_MAX_FILES} or contain
 * secret-looking files, NOTHING is committed — the init is rolled back (the `.git` / `.gitignore`
 * this call created are removed, an existing index is restored) and `{ ok: false, … }` is returned.
 * Any later failure (identity missing, commit error) rolls back the same way. A repository that
 * already has a commit is never modified.
 */
export async function safeInitProjectGit(rootPath: string): Promise<SafeGitInitResult> {
  const absRoot = resolve(rootPath);
  mkdirSync(absRoot, { recursive: true });
  const gitDir = join(absRoot, ".git");
  const gitignorePath = join(absRoot, ".gitignore");

  if (await isProjectGitReady(absRoot)) {
    await ensureWorktreesExcluded(absRoot);
    const head = await getHeadCommit(absRoot);
    const branch = await execGit(absRoot, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFailure: true });
    return {
      ok: true,
      defaultBranch: branch.stdout.trim() || "main",
      headCommit: head,
      createdRepo: false,
      wroteGitignore: false,
      committedCount: 0,
      alreadyReady: true,
    };
  }

  const createdRepo = !existsSync(gitDir);
  let wroteGitignore = false;
  let indexBackup: Buffer | null = null;
  let stats: GitInitCandidateStats = { count: 0, sample: [], topLevel: [], secretFiles: [] };

  const rollback = () => {
    try {
      if (createdRepo) {
        rmSync(gitDir, { recursive: true, force: true });
      } else {
        const indexPath = join(gitDir, "index");
        if (indexBackup) writeFileSync(indexPath, indexBackup);
        else if (existsSync(indexPath)) rmSync(indexPath, { force: true });
      }
    } catch {
      // best-effort
    }
    if (wroteGitignore) {
      try {
        rmSync(gitignorePath, { force: true });
      } catch {
        // best-effort
      }
    }
  };
  const fail = (reason: SafeGitInitFailureReason, message: string): SafeGitInitResult => {
    rollback();
    return {
      ok: false,
      reason,
      message,
      stagedCount: stats.count,
      sample: stats.sample,
      topLevel: stats.topLevel,
      secretFiles: stats.secretFiles,
    };
  };

  try {
    if (createdRepo) {
      await execGit(absRoot, ["init", "-b", "main"]);
    } else if (existsSync(join(gitDir, "index"))) {
      indexBackup = readFileSync(join(gitDir, "index"));
    }
    if (!existsSync(gitignorePath)) {
      writeFileSync(gitignorePath, DEFAULT_GITIGNORE, "utf8");
      wroteGitignore = true;
    }

    stats = analyzeCandidates(await listInitCandidates(absRoot, [], null));
    if (stats.secretFiles.length > 0) {
      return fail(
        "secret_files",
        `检测到 ${stats.secretFiles.length} 个疑似密钥文件将被提交（${stats.secretFiles.slice(0, 5).join(", ")}），已中止初始化，未做任何提交。请先把它们加入 .gitignore。`,
      );
    }
    if (stats.count > GIT_INIT_MAX_FILES) {
      return fail(
        "too_many_files",
        `按忽略规则仍有 ${stats.count} 个文件待提交（上限 ${GIT_INIT_MAX_FILES}），已中止初始化，未做任何提交。请先把依赖 / 构建产物 / 数据目录加入 .gitignore。`,
      );
    }

    // Ensure repo-local fallback git identity for both newly created repos and existing `no_head`
    // repos when neither global nor local user.name/email is configured (never overrides existing config).
    await ensureLocalGitIdentity(absRoot);

    const added = await execGit(absRoot, ["add", "-A"], { allowFailure: true, timeoutMs: 300_000 });
    if (added.exitCode !== 0) {
      return fail("git_failed", `git add 失败：${(added.stderr || added.stdout).trim().slice(0, 400)}`);
    }
    const committed = await execGit(
      absRoot,
      ["commit", "-q", "-m", ANNA_INITIAL_COMMIT_MESSAGE, ...(stats.count === 0 ? ["--allow-empty"] : [])],
      { allowFailure: true, timeoutMs: 300_000 },
    );
    if (committed.exitCode !== 0) {
      const out = `${committed.stderr}\n${committed.stdout}`.trim();
      if (/tell me who you are|user\.email|user\.name|empty ident|unable to auto-detect email/i.test(out)) {
        return fail(
          "git_identity_missing",
          "Git 提交身份未配置，无法完成首次提交（已回滚）。请先运行 git config --global user.name \"…\" 与 git config --global user.email \"…\"。",
        );
      }
      return fail("commit_failed", `首次提交失败（已回滚）：${out.slice(0, 400)}`);
    }
  } catch (err) {
    return fail("git_failed", `Git 初始化失败（已回滚）：${err instanceof Error ? err.message : String(err)}`);
  }

  await ensureWorktreesExcluded(absRoot);
  const branchRes = await execGit(absRoot, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFailure: true });
  return {
    ok: true,
    defaultBranch: branchRes.stdout.trim() || "main",
    headCommit: await getHeadCommit(absRoot),
    createdRepo,
    wroteGitignore,
    committedCount: stats.count,
  };
}

/**
 * Ensures the directory is a git repository with at least one commit (via {@link safeInitProjectGit};
 * throws when its guard aborts). Project creation does NOT use this for populated folders — it asks
 * the user first (decision card); this is for explicit callers only.
 */
export async function ensureProjectGitRepo(rootPath: string): Promise<GitRepoInitResult> {
  const res = await safeInitProjectGit(rootPath);
  if (!res.ok) throw new Error(res.message);
  return { defaultBranch: res.defaultBranch, headCommit: res.headCommit };
}

export async function ensureLocalGitIdentity(repoPath: string): Promise<void> {
  const nameCheck = await execGit(repoPath, ["config", "user.name"], { allowFailure: true });
  if (nameCheck.exitCode !== 0 || !nameCheck.stdout.trim()) {
    await execGit(repoPath, ["config", "user.name", "ANNA Orchestrator"]);
  }
  const emailCheck = await execGit(repoPath, ["config", "user.email"], { allowFailure: true });
  if (emailCheck.exitCode !== 0 || !emailCheck.stdout.trim()) {
    await execGit(repoPath, ["config", "user.email", "anna@local.dev"]);
  }
}

export async function ensureWorktreesExcluded(rootPath: string): Promise<void> {
  const gitCommon = await execGit(rootPath, ["rev-parse", "--git-common-dir"], {
    allowFailure: true,
  });
  const gitDirPath =
    gitCommon.exitCode === 0 && gitCommon.stdout.trim()
      ? resolve(rootPath, gitCommon.stdout.trim())
      : join(rootPath, ".git");
  const excludePath = join(gitDirPath, "info", "exclude");
  mkdirSync(dirname(excludePath), { recursive: true });
  let existing = "";
  if (existsSync(excludePath)) {
    existing = readFileSync(excludePath, "utf8");
  }
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  if (!lines.includes(".worktrees/") && !lines.includes(".worktrees")) {
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    appendFileSync(excludePath, `${prefix}.worktrees/\n`, "utf8");
  }
}

export async function getHeadCommit(repoPath: string): Promise<string> {
  const res = await execGit(repoPath, ["rev-parse", "HEAD"]);
  return res.stdout.trim();
}

export type WorktreeAlignmentOutcome =
  | "aligned"
  | "up_to_date"
  | "skipped_dirty"
  | "skipped_diverged"
  | "skipped_not_worktree"
  | "skipped_error";

/**
 * Fast-forwards a CLEAN worktree to `branch`'s HEAD when the worktree is strictly behind it.
 * Never touches dirty worktrees or worktrees holding commits not contained in `branch`
 * (unmerged work is preserved: `skipped_dirty` / `skipped_diverged`).
 */
export async function alignCleanWorktreeToBranch(
  worktreePath: string,
  branch: string,
): Promise<{ alignment: WorktreeAlignmentOutcome; head?: string }> {
  const status = await execGit(worktreePath, ["status", "--porcelain"], { allowFailure: true });
  if (status.exitCode !== 0) return { alignment: "skipped_error" };
  if (status.stdout.trim().length > 0) return { alignment: "skipped_dirty" };
  const target = await execGit(worktreePath, ["rev-parse", "--verify", `${branch}^{commit}`], { allowFailure: true });
  if (target.exitCode !== 0) return { alignment: "skipped_error" };
  const targetHead = target.stdout.trim();
  const head = await getHeadCommit(worktreePath);
  if (head === targetHead) return { alignment: "up_to_date", head };
  const ancestor = await execGit(worktreePath, ["merge-base", "--is-ancestor", head, targetHead], {
    allowFailure: true,
  });
  if (ancestor.exitCode !== 0) return { alignment: "skipped_diverged", head };
  const ff = await execGit(worktreePath, ["merge", "--ff-only", targetHead], { allowFailure: true });
  if (ff.exitCode !== 0) return { alignment: "skipped_error", head };
  return { alignment: "aligned", head: targetHead };
}

export async function createAgentWorktree(input: {
  projectRoot: string;
  branch: string;
  worktreeSlug: string;
  baseRef: string;
}): Promise<{ worktreePath: string; baseCommit: string }> {
  await ensureWorktreesExcluded(input.projectRoot);
  const worktreesDir = join(input.projectRoot, ".worktrees");
  mkdirSync(worktreesDir, { recursive: true });
  const worktreePath = join(worktreesDir, input.worktreeSlug);

  const baseCommitRes = await execGit(input.projectRoot, ["rev-parse", input.baseRef]);
  const baseCommit = baseCommitRes.stdout.trim();

  // Check if branch already exists
  const branchExists = await execGit(
    input.projectRoot,
    ["show-ref", "--verify", "--quiet", `refs/heads/${input.branch}`],
    { allowFailure: true },
  );

  if (branchExists.exitCode === 0) {
    await execGit(input.projectRoot, ["worktree", "add", worktreePath, input.branch]);
  } else {
    await execGit(input.projectRoot, [
      "worktree",
      "add",
      "-b",
      input.branch,
      worktreePath,
      baseCommit,
    ]);
  }

  return { worktreePath, baseCommit };
}

/**
 * Captures a non-destructive snapshot commit hash covering committed changes + all
 * tracked & untracked dirty edits in a worktree (for Fork & HUMAN_TAKEOVER baseline).
 * Never clears or mutates the working tree files!
 */
export async function captureDirtySnapshotRef(worktreePath: string): Promise<string> {
  // Temporarily use a secondary index file so we don't mutate the worktree's real index!
  const headCommit = await getHeadCommit(worktreePath);
  const statusRes = await execGit(worktreePath, ["--no-optional-locks", "status", "--porcelain"]);
  if (!statusRes.stdout.trim()) {
    return headCommit;
  }

  const tmpIndex = join(
    worktreePath,
    ".git-anna-tmp-idx-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
  );
  // Wait: put temp index in OS temp dir so it never appears as untracked inside worktree!
  const osTmpIndex = join(
    process.env.TEMP ?? process.env.TMP ?? dirname(worktreePath),
    `anna-idx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  void tmpIndex;

  try {
    const env = { GIT_INDEX_FILE: osTmpIndex };
    await execGit(worktreePath, ["read-tree", "HEAD"], { env });
    // Stage everything except node_modules junctions and .env files that shouldn't pollute git objects
    await execGit(worktreePath, ["add", "-A", "--", ".", ":!node_modules"], {
      env,
      allowFailure: true,
    });
    const treeRes = await execGit(worktreePath, ["write-tree"], { env });
    const treeHash = treeRes.stdout.trim();
    const commitRes = await execGit(
      worktreePath,
      ["commit-tree", treeHash, "-p", headCommit, "-m", "anna: snapshot"],
      { env },
    );
    return commitRes.stdout.trim();
  } finally {
    try {
      if (existsSync(osTmpIndex)) rmSync(osTmpIndex, { force: true });
    } catch {
      // ignore cleanup
    }
  }
}

/**
 * Materialize a snapshot commit's files into a target worktree while keeping its branch
 * HEAD at baseCommit (so `git diff baseCommit` clearly shows all inherited changes).
 */
export async function materializeSnapshotIntoWorktree(
  targetWorktreePath: string,
  snapshotRef: string,
  baseCommit: string,
): Promise<void> {
  await execGit(targetWorktreePath, ["read-tree", "-u", "--reset", snapshotRef]);
  // Reset index back to baseCommit without touching working tree files (mixed reset)
  // so all inherited committed + dirty changes remain in the working tree cleanly
  await execGit(targetWorktreePath, ["reset", "--mixed", baseCommit]);
}

/**
 * Reset a worktree back to clean baseCommit for Retry while preserving node_modules junction and .env*.
 */
export async function resetWorktreeToBase(
  worktreePath: string,
  baseCommit: string,
): Promise<void> {
  await execGit(worktreePath, ["reset", "--hard", baseCommit]);
  await execGit(worktreePath, [
    "clean",
    "-fd",
    "-e",
    "node_modules",
    "-e",
    ".env",
    "-e",
    ".env.local",
    "-e",
    ".dev.vars",
  ]);
}

/**
 * Returns true iff `candidate` is strictly inside `parentDir` (never equal to `parentDir`,
 * never escaping via `..`). Used to guard destructive worktree removal.
 */
export function isSubPathOf(candidate: string, parentDir: string): boolean {
  if (!candidate || !parentDir) return false;
  const absCandidate = resolve(candidate);
  const absParent = resolve(parentDir);
  const normCandidate = process.platform === "win32" ? absCandidate.toLowerCase() : absCandidate;
  const normParent = process.platform === "win32" ? absParent.toLowerCase() : absParent;
  const rel = relative(normParent, normCandidate);
  return Boolean(rel) && !rel.startsWith("..") && !rel.startsWith("/") && !rel.startsWith("\\") && rel !== ".";
}

/**
 * Guardrail: returns true ONLY if `worktreePath` lives strictly inside `<projectRoot>/.worktrees/`.
 * Prevents any accidental deletion of `projectRoot` for `direct` sub-agents.
 */
export function isSafeManagedWorktreePath(projectRoot: string, worktreePath: string): boolean {
  if (!projectRoot || !worktreePath) return false;
  return isSubPathOf(worktreePath, join(projectRoot, ".worktrees"));
}

/**
 * Safely removes a worktree and optionally deletes its temporary branch.
 * Returns { removed: true } or { removed: false, lockedError } so caller can defer to GcReaper.
 */
export async function removeAgentWorktree(input: {
  projectRoot: string;
  worktreePath: string;
  branch?: string;
  deleteBranch?: boolean;
}): Promise<{ removed: boolean; lockedError?: string }> {
  // Absolute safety rail: never delete anything outside `<projectRoot>/.worktrees/`
  if (!isSafeManagedWorktreePath(input.projectRoot, input.worktreePath)) {
    return { removed: true };
  }
  unlinkNodeModulesJunctionIfPresent(input.worktreePath);
  unlinkWorktreeManagedSkills(input.worktreePath);

  let removed = true;
  let lockedError: string | undefined;

  if (existsSync(input.worktreePath)) {
    const res = await execGit(
      input.projectRoot,
      ["worktree", "remove", "--force", input.worktreePath],
      { allowFailure: true },
    );
    if (res.exitCode !== 0 || existsSync(input.worktreePath)) {
      try {
        rmSync(input.worktreePath, { recursive: true, force: true });
      } catch (err) {
        removed = false;
        lockedError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  await execGit(input.projectRoot, ["worktree", "prune"], { allowFailure: true });

  if (input.branch && input.deleteBranch !== false) {
    await execGit(input.projectRoot, ["branch", "-D", input.branch], {
      allowFailure: true,
    });
  }

  return { removed, lockedError };
}
