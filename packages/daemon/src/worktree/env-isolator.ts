/**
 * Worktree environment isolation & Orca-style 4-step warm-up pipeline.
 * Inspired by huacnlee/noop (MIT) src/test-isolation.ts and stablyai/orca (MIT).
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { filterSafeCustomToolEnv } from "@anna/shared";
import type { ProjectRecord } from "../db/repos/project.repo.ts";
import { WINDOWS_BASE_AGENT_ENV } from "./git.ts";
import { isSubPathOf } from "./manager.ts";
import {
  mountWorktreeManagedSkills,
  unlinkWorktreeManagedSkills,
  type WorktreeSkillMountItem,
} from "../cli-supply/skill-sync-engine.ts";
import { inspectProjectAnnaYaml, validateRepoRelativeConfigPath } from "./anna-yaml.ts";

export interface WarmupResult {
  copiedFiles: string[];
  symlinkedDirs?: string[];
  cargoSharedDir: string | null;
  nodeModulesJunctioned: boolean;
  mountedSkillSlugs: string[];
  setupHookRan: string | null;
  setupHookExitCode: number | null;
  annaYamlApplied?: boolean;
  annaYamlRequiresConfirmation?: boolean;
}

export async function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => {
      srv.close(() => resolve(true));
    });
  });
}

/**
 * Probe candidate port offset (starting at baseOffset) so 3000 + offset is free.
 */
export async function probeAvailablePortOffset(baseOffset: number): Promise<number> {
  let candidate = baseOffset;
  for (let i = 0; i < 20; i++) {
    if (await isPortAvailable(3000 + candidate)) {
      return candidate;
    }
    candidate += 100;
  }
  return baseOffset;
}

export interface WorktreeEnvBuildOptions {
  /**
   * When set (e.g. `%ANNA_HOME%/tools/huacnlee-cargo`), prepends this directory to `PATH`
   * for Rust repos (`Cargo.toml` present), injects `CARGO_FORK_AUTO_UPDATE=0`, and skips injecting
   * `.worktrees/.shared-cargo-target` so `huacnlee/cargo` natively manages fine-grained locks,
   * shared `$CARGO_HOME/targets/` build cache, and auto-cleanup.
   */
  huacnleeCargoBinDir?: string | null;
  /** Optional custom `CARGO_HOME` directory when `huacnlee/cargo` is enabled (null/empty keeps system default `~/.cargo`). */
  huacnleeCargoHomeDir?: string | null;
  /** Optional safe environment variables aggregated from enabled declarative custom CLI tools (`~/.anna/tools/*.json`). */
  customToolsEnv?: Record<string, string> | null;
  /** Platform override for deterministic PATH separator testing (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
  /** Base PATH override for deterministic testing (defaults to `env.PATH ?? env.Path ?? process.env.PATH ?? process.env.Path`). */
  basePath?: string;
}

export function prependDirToPath(
  existingPath: string,
  dir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const sep = platform === "win32" ? ";" : ":";
  const trimmedDir = dir.trim();
  if (!trimmedDir) return existingPath;
  const normTarget = platform === "win32" ? trimmedDir.toLowerCase() : trimmedDir;
  const parts = existingPath
    .split(sep)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && (platform === "win32" ? p.toLowerCase() : p) !== normTarget);
  return [trimmedDir, ...parts].join(sep);
}

export function buildIsolatedWorktreeEnv(
  project: ProjectRecord,
  worktreePath: string,
  branch: string,
  portOffset: number,
  extraEnv?: Record<string, string>,
  options?: WorktreeEnvBuildOptions,
): Record<string, string> {
  const safeCustomToolsEnv = options?.customToolsEnv
    ? filterSafeCustomToolEnv(options.customToolsEnv)
    : {};
  const env: Record<string, string> = {
    ...WINDOWS_BASE_AGENT_ENV,
    ...safeCustomToolsEnv,
    ANNA_PROJECT_ROOT: project.rootPath,
    ANNA_WORKTREE_PATH: worktreePath,
    ANNA_BRANCH: branch,
    ANNA_WORKTREE_BRANCH: branch,
    ANNA_PORT_OFFSET: String(portOffset),
    PORT: String(3000 + portOffset),
    VITE_PORT: String(5173 + portOffset),
    DEV_PORT: String(8000 + portOffset),
    ...(extraEnv ?? {}),
  };

  if (existsSync(join(project.rootPath, "Cargo.toml"))) {
    const cargoBinDir = options?.huacnleeCargoBinDir?.trim();
    if (cargoBinDir) {
      const platform = options?.platform ?? process.platform;
      const existingPath =
        options?.basePath ?? env.PATH ?? env.Path ?? process.env.PATH ?? process.env.Path ?? "";
      env.PATH = prependDirToPath(existingPath, cargoBinDir, platform);
      if (platform === "win32" && "Path" in env) {
        delete env.Path;
      }
      // ANNA Tools toolbox exclusively manages huacnlee/cargo version checks & SHA256-verified upgrades.
      env.CARGO_FORK_AUTO_UPDATE = "0";
      const customCargoHome = options?.huacnleeCargoHomeDir?.trim();
      if (customCargoHome) {
        mkdirSync(customCargoHome, { recursive: true });
        env.CARGO_HOME = customCargoHome;
      }
      if (Bun.which("sccache")) {
        env.RUSTC_WRAPPER = "sccache";
      }
    } else {
      const sharedTarget = join(project.rootPath, ".worktrees", ".shared-cargo-target");
      mkdirSync(sharedTarget, { recursive: true });
      env.CARGO_TARGET_DIR = sharedTarget;
      if (Bun.which("sccache")) {
        env.RUSTC_WRAPPER = "sccache";
      }
    }
  }

  return env;
}

export function isSymlinkOrJunction(targetPath: string): boolean {
  try {
    return lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

export function unlinkNodeModulesJunctionIfPresent(worktreePath: string): boolean {
  const wtNodeModules = join(worktreePath, "node_modules");
  if (isSymlinkOrJunction(wtNodeModules)) {
    try {
      unlinkSync(wtNodeModules);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function detectHookScript(projectRoot: string, kind: "setup" | "teardown"): string | null {
  const annaDir = join(projectRoot, ".anna");
  let realAnnaDir: string;
  try {
    const dirStat = lstatSync(annaDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    realAnnaDir = realpathSync(annaDir);
  } catch {
    return null;
  }

  const candidates =
    kind === "setup"
      ? [
          join(annaDir, "setup.ps1"),
          join(annaDir, "setup.cmd"),
          join(annaDir, "setup.bat"),
          join(annaDir, "setup.sh"),
          join(annaDir, "setup"),
        ]
      : [
          join(annaDir, "teardown.ps1"),
          join(annaDir, "teardown.cmd"),
          join(annaDir, "teardown.bat"),
          join(annaDir, "teardown.sh"),
          join(annaDir, "teardown"),
        ];

  for (const file of candidates) {
    try {
      // R2-P0-04: Strictly reject symbolic links and verify resolved realpath stays inside `.anna/`
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const realFile = realpathSync(file);
      if (!isSubPathOf(realFile, realAnnaDir)) continue;
      return realFile;
    } catch {
      // ENOENT or unreadable
    }
  }
  return null;
}

async function runHookCommand(
  cmdOrScript: string,
  cwd: string,
  env: Record<string, string>,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  let argv: string[];
  const lower = cmdOrScript.toLowerCase();
  if (lower.endsWith(".ps1") && existsSync(cmdOrScript)) {
    const psExe = Bun.which("pwsh") ?? "powershell.exe";
    argv = [psExe, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", cmdOrScript];
  } else if ((lower.endsWith(".cmd") || lower.endsWith(".bat")) && existsSync(cmdOrScript)) {
    argv = ["cmd.exe", "/d", "/s", "/c", "call", cmdOrScript];
  } else if (process.platform === "win32") {
    argv = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmdOrScript];
  } else {
    argv = ["sh", "-c", cmdOrScript];
  }

  const proc = Bun.spawn(argv, {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

/**
 * Execute the 4-step Orca-style Worktree warm-up pipeline:
 *  Step A: Copy local untracked env files (.env, .env.local, .dev.vars)
 *  Step B: Prepare shared CARGO_TARGET_DIR if Cargo.toml exists
 *  Step C: Create Windows NTFS directory junction for node_modules (< 5ms, no admin required)
 *  Step D: Run .anna/setup.ps1 / .anna/setup or project.setupHookCmd
 */
export async function runWorktreeWarmup(
  project: ProjectRecord,
  worktreePath: string,
  branch: string,
  portOffset: number,
  extra?: {
    managedSkills?: WorktreeSkillMountItem[];
    skillsStoreDir?: string;
    /** P0-07: Mandatory lock (e.g. external Fork PR) that blocks ALL repo automation & hooks. */
    automationLocked?: boolean;
    /** Advanced Security Boundary: allow HTTP_PROXY/HTTPS_PROXY/NO_PROXY in `anna.yaml` `worktree.env`. */
    allowProxyEnv?: boolean;
    /** Active managed `huacnlee/cargo` bin directory when enabled & installed. */
    huacnleeCargoBinDir?: string | null;
    /** Optional custom `CARGO_HOME` directory when `huacnlee/cargo` is enabled. */
    huacnleeCargoHomeDir?: string | null;
    /** Optional safe environment variables aggregated from enabled declarative custom CLI tools. */
    customToolsEnv?: Record<string, string> | null;
    onAnnaYamlNeedsConfirmation?: (inspection: ReturnType<typeof inspectProjectAnnaYaml>) => void;
  },
): Promise<WarmupResult> {
  const copiedFiles: string[] = [];
  const symlinkedDirs: string[] = [];
  const automationLocked = extra?.automationLocked === true;

  // O-P0-3 / P0-06 / P0-07: Inspect repo-optional `anna.yaml` & `.anna/*` scripts (strictly enforce SHA-256 gate & Fork PR lock!)
  const yamlInspection = inspectProjectAnnaYaml(project.rootPath, project.annaYamlApprovedSha256, {
    allowProxyEnv: extra?.allowProxyEnv === true,
  });
  const approvedYaml =
    !automationLocked && yamlInspection.approved && yamlInspection.config
      ? yamlInspection.config
      : null;
  if (!automationLocked && yamlInspection.requiresConfirmation) {
    extra?.onAnnaYamlNeedsConfirmation?.(yamlInspection);
  }

  const copyCandidates = Array.from(
    new Set([
      ...project.copyUntracked,
      ...(approvedYaml?.worktree?.copyUntracked ?? []),
    ]),
  );

  // Step A: copy untracked env files (with path-traversal guard)
  for (const rel of copyCandidates) {
    const check = validateRepoRelativeConfigPath(project.rootPath, rel);
    if (!check.ok) continue;
    const src = join(project.rootPath, check.normalized);
    const dst = join(worktreePath, check.normalized);
    if (existsSync(src) && !existsSync(dst)) {
      try {
        mkdirSync(dirname(dst), { recursive: true });
        copyFileSync(src, dst);
        copiedFiles.push(check.normalized);
      } catch {
        // non-fatal copy error
      }
    }
  }

  // Step A2: symlink additional approved dirs declared in anna.yaml `worktree.symlinkDirs`
  for (const rel of approvedYaml?.worktree?.symlinkDirs ?? []) {
    const check = validateRepoRelativeConfigPath(project.rootPath, rel);
    if (!check.ok) continue;
    const src = join(project.rootPath, check.normalized);
    const dst = join(worktreePath, check.normalized);
    if (existsSync(src) && !existsSync(dst)) {
      try {
        mkdirSync(dirname(dst), { recursive: true });
        symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
        symlinkedDirs.push(check.normalized);
      } catch {
        // non-fatal symlink error
      }
    }
  }

  // Step B: Cargo shared cache (skipped when huacnlee/cargo is enabled so it manages fine-grained cache natively)
  let cargoSharedDir: string | null = null;
  if (existsSync(join(project.rootPath, "Cargo.toml")) && !extra?.huacnleeCargoBinDir?.trim()) {
    cargoSharedDir = join(project.rootPath, ".worktrees", ".shared-cargo-target");
    mkdirSync(cargoSharedDir, { recursive: true });
  }

  // Step C: NTFS Junction for node_modules
  let nodeModulesJunctioned = false;
  const rootNodeModules = join(project.rootPath, "node_modules");
  const wtNodeModules = join(worktreePath, "node_modules");
  if (existsSync(rootNodeModules) && !existsSync(wtNodeModules)) {
    try {
      symlinkSync(
        rootNodeModules,
        wtNodeModules,
        process.platform === "win32" ? "junction" : "dir",
      );
      nodeModulesJunctioned = true;
    } catch {
      nodeModulesJunctioned = false;
    }
  }

  // Step D: Setup hook (P0-06: `.anna/setup.*` requires approved SHA-256; P0-07: `automationLocked` skips ALL hooks!)
  const env = buildIsolatedWorktreeEnv(
    project,
    worktreePath,
    branch,
    portOffset,
    approvedYaml?.worktree?.env,
    {
      huacnleeCargoBinDir: extra?.huacnleeCargoBinDir,
      huacnleeCargoHomeDir: extra?.huacnleeCargoHomeDir,
      customToolsEnv: extra?.customToolsEnv,
    },
  );
  const repoSetupScript =
    !automationLocked && yamlInspection.approved ? detectHookScript(project.rootPath, "setup") : null;
  const hook = automationLocked
    ? null
    : (project.setupHookCmd ?? approvedYaml?.worktree?.setupCmd ?? repoSetupScript);
  let setupHookRan: string | null = null;
  let setupHookExitCode: number | null = null;
  if (hook) {
    setupHookRan = hook;
    const res = await runHookCommand(hook, worktreePath, env);
    setupHookExitCode = res.exitCode;
  }

  // Step E: Mount targeted ANNA-managed skills via NTFS junctions + .git/info/exclude (0 Git pollution)
  let mountedSkillSlugs: string[] = [];
  if (extra?.managedSkills && extra.managedSkills.length > 0 && extra.skillsStoreDir) {
    const mounted = mountWorktreeManagedSkills(
      worktreePath,
      extra.managedSkills,
      extra.skillsStoreDir,
    );
    mountedSkillSlugs = mounted.excludedSlugs;
  }

  return {
    copiedFiles,
    ...(symlinkedDirs.length > 0 ? { symlinkedDirs } : {}),
    cargoSharedDir,
    nodeModulesJunctioned,
    mountedSkillSlugs,
    setupHookRan,
    setupHookExitCode,
    annaYamlApplied: approvedYaml !== null,
    annaYamlRequiresConfirmation: yamlInspection.requiresConfirmation,
  };
}

export async function runWorktreeTeardown(
  project: ProjectRecord,
  worktreePath: string,
  branch: string,
  portOffset: number,
  options?: { automationLocked?: boolean; allowProxyEnv?: boolean },
): Promise<{ ran: string | null; exitCode: number | null }> {
  unlinkWorktreeManagedSkills(worktreePath);
  const automationLocked = options?.automationLocked === true;
  const yamlInspection = inspectProjectAnnaYaml(project.rootPath, project.annaYamlApprovedSha256, {
    allowProxyEnv: options?.allowProxyEnv === true,
  });
  const approvedYaml =
    !automationLocked && yamlInspection.approved && yamlInspection.config
      ? yamlInspection.config
      : null;
  // Unlink any approved symlinkDirs before worktree removal
  for (const rel of approvedYaml?.worktree?.symlinkDirs ?? []) {
    const check = validateRepoRelativeConfigPath(project.rootPath, rel);
    if (!check.ok) continue;
    const dst = join(worktreePath, check.normalized);
    if (isSymlinkOrJunction(dst)) {
      try {
        unlinkSync(dst);
      } catch {
        // ignore
      }
    }
  }
  const repoTeardownScript =
    !automationLocked && yamlInspection.approved
      ? detectHookScript(project.rootPath, "teardown")
      : null;
  const hook = automationLocked
    ? null
    : (project.teardownHookCmd ?? approvedYaml?.worktree?.teardownCmd ?? repoTeardownScript);
  if (!hook) return { ran: null, exitCode: null };
  const env = buildIsolatedWorktreeEnv(
    project,
    worktreePath,
    branch,
    portOffset,
    approvedYaml?.worktree?.env,
  );
  const cwd = existsSync(worktreePath) ? worktreePath : project.rootPath;
  const res = await runHookCommand(hook, cwd, env);
  return { ran: hook, exitCode: res.exitCode };
}
