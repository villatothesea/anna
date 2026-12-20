/**
 * O-P0-3: Repo-optional `anna.yaml` parser, path-traversal guard, and SHA-256 confirmation gate.
 *
 * Security invariants:
 * - Zero arbitrary YAML tag execution (rejects `!!...` tags).
 * - Every path in `worktree.copyUntracked` and `worktree.symlinkDirs` is strictly validated
 *   against absolute paths, drive letters, UNC shares, `..` traversal, `.git` internals,
 *   and symlink escapes outside `projectRoot`.
 * - First-time or modified `anna.yaml` files NEVER execute `setupCmd`/`teardownCmd`/`verifyCmd`
 *   or custom symlinks/copies until the exact SHA-256 digest is explicitly approved by the user
 *   (stored on `projects.anna_yaml_approved_sha256` or approved via DecisionGate).
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type {
  AnnaYamlConfigDTO,
  AnnaYamlInspectionDTO,
  AnnaYamlServiceSpecDTO,
  AnnaYamlWorktreeConfigDTO,
} from "@anna/shared";
import { isSubPathOf } from "./manager.ts";

export const ANNA_YAML_FILENAMES = ["anna.yaml", "anna.yml"] as const;
const MAX_ANNA_YAML_BYTES = 64 * 1024;

/**
 * P0-06: High-risk OS/runtime/daemon environment variables that `anna.yaml` `worktree.env` is
 * strictly forbidden from overriding (prevents PATH hijacking, NODE_OPTIONS RCE, token theft).
 */
export const FORBIDDEN_ANNA_YAML_ENV_KEYS = new Set([
  "PATH",
  "PATHEXT",
  "COMSPEC",
  "SYSTEMROOT",
  "WINDIR",
  "NODE_OPTIONS",
  "BUN_OPTIONS",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "ANNA_TOKEN",
  "ANNA_AUTH_TOKEN",
  "ANNA_RELAY_SECRET",
  "ANNA_HOME",
  "ANNA_ENDPOINT_SCRIPT",
  "ELECTRON_RUN_AS_NODE",
  "NODE_EXTRA_CA_CERTS",
  "NPM_CONFIG_SCRIPT_SHELL",
  "PSMODULEPATH",
  "BASH_ENV",
  "ENV",
  "PROMPT_COMMAND",
  "IFS",
  "GIT_SSH_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_TEMPLATE_DIR",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_EXTERNAL_DIFF",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "RUBYOPT",
  "PERL5OPT",
]);

/** Proxy env keys optionally permitted in `anna.yaml` `worktree.env` when `allowProxyEnvInAnnaYaml` is enabled. */
export const ANNA_YAML_PROXY_ENV_KEYS = new Set(["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]);

export interface AnnaYamlParseOptions {
  /** When true, permits `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` (case-insensitive) in `worktree.env`. */
  allowProxyEnv?: boolean;
}

const WINDOWS_RESERVED_BASENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const ANNA_REPO_HOOK_CANDIDATES: readonly string[] = [
  ".anna/setup.ps1",
  ".anna/setup.cmd",
  ".anna/setup.bat",
  ".anna/setup.sh",
  ".anna/setup",
  ".anna/teardown.ps1",
  ".anna/teardown.cmd",
  ".anna/teardown.bat",
  ".anna/teardown.sh",
  ".anna/teardown",
];

export interface RepoAnnaHookScanResult {
  scripts: string[];
  symlinkErrors: string[];
}

/**
 * P0-06 / R2-P0-04: Scans `.anna/setup*` / `.anna/teardown*` scripts in `projectRoot`.
 * Strictly detects & rejects symlinks/junctions on `.anna` or any hook script so an attacker
 * cannot bypass SHA-256 hashing via `.anna/setup.ps1 -> ../evil.ps1`!
 */
export function scanRepoAnnaHookScripts(projectRoot: string): RepoAnnaHookScanResult {
  const scripts: string[] = [];
  const symlinkErrors: string[] = [];
  const annaDir = join(projectRoot, ".anna");
  let realAnnaDir: string | null = null;
  if (existsSync(annaDir)) {
    try {
      const dirStat = lstatSync(annaDir);
      if (dirStat.isSymbolicLink()) {
        symlinkErrors.push(".anna directory is a symbolic link/junction (forbidden for security)");
        return { scripts, symlinkErrors };
      }
      if (!dirStat.isDirectory()) {
        return { scripts, symlinkErrors };
      }
      realAnnaDir = realpathSync(annaDir);
    } catch {
      symlinkErrors.push("Failed to inspect .anna directory safely");
      return { scripts, symlinkErrors };
    }
  } else {
    // Check dangling symlink `.anna` via lstatSync
    try {
      if (lstatSync(annaDir).isSymbolicLink()) {
        symlinkErrors.push(".anna directory is a symbolic link/junction (forbidden for security)");
      }
    } catch {
      // does not exist
    }
    return { scripts, symlinkErrors };
  }

  for (const rel of ANNA_REPO_HOOK_CANDIDATES) {
    const abs = join(projectRoot, rel);
    try {
      const lst = lstatSync(abs);
      if (lst.isSymbolicLink()) {
        symlinkErrors.push(`Repo hook script '${rel}' is a symbolic link (forbidden for security)`);
        continue;
      }
      if (!lst.isFile()) continue;
      const realAbs = realpathSync(abs);
      if (realAnnaDir && !isSubPathOf(realAbs, realAnnaDir)) {
        symlinkErrors.push(`Repo hook script '${rel}' escapes .anna directory`);
        continue;
      }
      scripts.push(rel);
    } catch {
      // ENOENT or unreadable
    }
  }
  return { scripts, symlinkErrors };
}

/** P0-06: Returns repo-relative paths of any `.anna/setup*` / `.anna/teardown*` scripts present in `projectRoot`. */
export function listRepoAnnaHookScripts(projectRoot: string): string[] {
  return scanRepoAnnaHookScripts(projectRoot).scripts;
}

export function findAnnaYamlFile(projectRoot: string): string | null {
  for (const name of ANNA_YAML_FILENAMES) {
    const candidate = join(projectRoot, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function computeAnnaYamlSha256(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/**
 * Validates that a repo-relative config path stays strictly inside `projectRoot`
 * (no absolute paths, no drive letters, no UNC, no `..`, no `.git`, no symlink escape).
 */
export function validateRepoRelativeConfigPath(
  projectRoot: string,
  rawRel: string,
): { ok: true; normalized: string } | { ok: false; error: string } {
  const trimmed = rawRel.trim();
  if (!trimmed) return { ok: false, error: "Empty path entry" };
  if (trimmed.includes("\0")) return { ok: false, error: `NUL byte in path: ${trimmed}` };
  if (isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("\\\\") || trimmed.startsWith("/")) {
    return { ok: false, error: `Absolute path forbidden in anna.yaml: ${trimmed}` };
  }
  const normalized = trimmed.replace(/\\/g, "/").replace(/^\.\//, "");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return { ok: false, error: `Invalid path: ${trimmed}` };
  for (const seg of segments) {
    if (seg === ".." || seg === ".") {
      return { ok: false, error: `Path traversal segment '${seg}' forbidden in anna.yaml: ${trimmed}` };
    }
    // P1-07: Reject NTFS Alternate Data Streams (`:`), trailing dots/spaces (`.git.`), & Windows device names
    if (seg.includes(":")) {
      return { ok: false, error: `Colon / NTFS ADS forbidden in anna.yaml path: ${trimmed}` };
    }
    if (/[.\s]$/.test(seg)) {
      return { ok: false, error: `Trailing dot or space forbidden in anna.yaml path segment '${seg}': ${trimmed}` };
    }
    if (WINDOWS_RESERVED_BASENAME_RE.test(seg)) {
      return { ok: false, error: `Windows reserved device name forbidden in anna.yaml path: ${trimmed}` };
    }
  }
  if (segments[0]!.toLowerCase() === ".git") {
    return { ok: false, error: `.git internal path forbidden in anna.yaml: ${trimmed}` };
  }
  const absRoot = resolve(projectRoot);
  const absTarget = resolve(absRoot, normalized);
  if (!isSubPathOf(absTarget, absRoot)) {
    return { ok: false, error: `Path escapes project root: ${trimmed}` };
  }
  // P1-07: Walk up to nearest existing ancestor and verify realpath stays inside realRoot
  // (blocks symlink/junction escape even when the leaf file/dir does not exist yet!)
  if (existsSync(absRoot)) {
    try {
      const realRoot = realpathSync(absRoot);
      let probe = absTarget;
      while (!existsSync(probe)) {
        const parent = dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (existsSync(probe)) {
        const realProbe = realpathSync(probe);
        if (!isSubPathOf(realProbe, realRoot) && realProbe.toLowerCase() !== realRoot.toLowerCase()) {
          return { ok: false, error: `Symlink/junction target escapes project root: ${trimmed}` };
        }
      }
    } catch {
      return { ok: false, error: `Failed to verify realpath safety for: ${trimmed}` };
    }
  }
  return { ok: true, normalized: segments.join("/") };
}

function unquoteScalar(raw: string): string {
  const t = raw.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    const inner = t.slice(1, -1);
    if (t.startsWith('"')) {
      return inner
        .replace(/\\n/g, "\n")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\");
    }
    return inner.replace(/''/g, "'");
  }
  return t;
}

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && line[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]!))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function splitKeyVal(text: string): { key: string; value: string } | null {
  const idx = text.indexOf(":");
  if (idx <= 0) return null;
  const key = text.slice(0, idx).trim();
  const value = text.slice(idx + 1).trim();
  return key ? { key, value } : null;
}

/**
 * Parses a safe subset of YAML tailored for `anna.yaml`:
 * - `version: 1`
 * - `verifyCmd: "..."` (or `verify_cmd`)
 * - `worktree:` (`copyUntracked`, `symlinkDirs`, `setupCmd`, `teardownCmd`, `env`)
 * - `services:` (array of `{ name, subdomain, portBase, protocol, healthPath }`)
 */
export function parseAnnaYaml(
  raw: string,
  projectRoot: string,
  options?: AnnaYamlParseOptions,
): { config: AnnaYamlConfigDTO | null; errors: string[] } {
  const errors: string[] = [];
  if (Buffer.byteLength(raw, "utf8") > MAX_ANNA_YAML_BYTES) {
    return { config: null, errors: [`anna.yaml exceeds max size (${MAX_ANNA_YAML_BYTES} bytes)`] };
  }
  if (/!![a-zA-Z0-9_/-]+/.test(raw)) {
    return { config: null, errors: ["Unsafe YAML tags (!!...) are forbidden in anna.yaml"] };
  }

  const lines = raw.split(/\r?\n/);
  let version = 1;
  let verifyCmd: string | undefined;
  const worktree: AnnaYamlWorktreeConfigDTO = {};
  const copyUntracked: string[] = [];
  const symlinkDirs: string[] = [];
  const envMap: Record<string, string> = {};
  const services: AnnaYamlServiceSpecDTO[] = [];

  type TopSection = "root" | "worktree" | "services";
  type WorktreeSub = "none" | "copyUntracked" | "symlinkDirs" | "env";
  let section: TopSection = "root";
  let wtSub: WorktreeSub = "none";
  let currentService: Partial<AnnaYamlServiceSpecDTO> | null = null;

  const flushService = () => {
    if (!currentService) return;
    const name = currentService.name?.trim();
    const portBase = currentService.portBase;
    if (!name) {
      errors.push("services[] entry missing required 'name'");
    } else if (!Number.isInteger(portBase) || portBase! < 1 || portBase! > 65535) {
      errors.push(`services[${name}] invalid 'portBase': ${String(portBase)}`);
    } else {
      services.push({
        name,
        ...(currentService.subdomain ? { subdomain: currentService.subdomain } : {}),
        portBase: portBase!,
        ...(currentService.protocol ? { protocol: currentService.protocol } : {}),
        ...(currentService.healthPath ? { healthPath: currentService.healthPath } : {}),
      });
    }
    currentService = null;
  };

  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    const stripped = stripInlineComment(lines[lineNo]!);
    if (!stripped.trim()) continue;
    const indent = stripped.length - stripped.trimStart().length;
    const content = stripped.trimStart();

    if (indent === 0) {
      flushService();
      wtSub = "none";
      const kv = splitKeyVal(content);
      if (!kv) {
        errors.push(`Line ${lineNo + 1}: invalid syntax '${content}'`);
        continue;
      }
      if (kv.key === "version") {
        const v = Number(unquoteScalar(kv.value));
        if (!Number.isInteger(v) || v < 1) {
          errors.push(`Line ${lineNo + 1}: invalid version '${kv.value}'`);
        } else {
          version = v;
        }
        section = "root";
      } else if (kv.key === "verifyCmd" || kv.key === "verify_cmd") {
        verifyCmd = unquoteScalar(kv.value) || undefined;
        section = "root";
      } else if (kv.key === "worktree") {
        section = "worktree";
      } else if (kv.key === "services") {
        section = "services";
      } else {
        // Ignore unknown top-level keys gracefully for forward compatibility
        section = "root";
      }
      continue;
    }

    if (section === "worktree") {
      if (indent <= 2 && !content.startsWith("- ")) {
        wtSub = "none";
        const kv = splitKeyVal(content);
        if (!kv) {
          errors.push(`Line ${lineNo + 1}: invalid worktree entry '${content}'`);
          continue;
        }
        if (kv.key === "copyUntracked" || kv.key === "copy_untracked") {
          wtSub = "copyUntracked";
          if (kv.value.startsWith("[") && kv.value.endsWith("]")) {
            const items = kv.value.slice(1, -1).split(",").map((s) => unquoteScalar(s)).filter(Boolean);
            for (const it of items) copyUntracked.push(it);
            wtSub = "none";
          }
        } else if (
          kv.key === "symlinkDirs" ||
          kv.key === "symlink_dirs" ||
          kv.key === "sharedDirectories" ||
          kv.key === "shared_directories"
        ) {
          wtSub = "symlinkDirs";
          if (kv.value.startsWith("[") && kv.value.endsWith("]")) {
            const items = kv.value.slice(1, -1).split(",").map((s) => unquoteScalar(s)).filter(Boolean);
            for (const it of items) symlinkDirs.push(it);
            wtSub = "none";
          }
        } else if (kv.key === "setupCmd" || kv.key === "setup_cmd") {
          worktree.setupCmd = unquoteScalar(kv.value) || undefined;
        } else if (kv.key === "teardownCmd" || kv.key === "teardown_cmd") {
          worktree.teardownCmd = unquoteScalar(kv.value) || undefined;
        } else if (kv.key === "env") {
          wtSub = "env";
        }
      } else if (wtSub === "copyUntracked" && content.startsWith("- ")) {
        const val = unquoteScalar(content.slice(2));
        if (val) copyUntracked.push(val);
      } else if (wtSub === "symlinkDirs" && content.startsWith("- ")) {
        const val = unquoteScalar(content.slice(2));
        if (val) symlinkDirs.push(val);
      } else if (wtSub === "env") {
        const kv = splitKeyVal(content);
        if (kv) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(kv.key)) {
            errors.push(`Line ${lineNo + 1}: invalid env var name '${kv.key}'`);
          } else {
            const upperKey = kv.key.toUpperCase();
            const allowedByProxyToggle =
              options?.allowProxyEnv === true && ANNA_YAML_PROXY_ENV_KEYS.has(upperKey);
            if (!allowedByProxyToggle && FORBIDDEN_ANNA_YAML_ENV_KEYS.has(upperKey)) {
              errors.push(
                `Line ${lineNo + 1}: overriding protected system/runtime env var '${kv.key}' is forbidden in anna.yaml`,
              );
            } else {
              envMap[kv.key] = unquoteScalar(kv.value);
            }
          }
        }
      }
      continue;
    }

    if (section === "services") {
      if (content.startsWith("- ")) {
        flushService();
        currentService = {};
        const rest = content.slice(2).trim();
        const kv = splitKeyVal(rest);
        if (kv) assignServiceField(currentService, kv.key, kv.value, lineNo + 1, errors);
      } else if (currentService) {
        const kv = splitKeyVal(content);
        if (kv) assignServiceField(currentService, kv.key, kv.value, lineNo + 1, errors);
      }
    }
  }

  flushService();

  // Strictly validate every path in copyUntracked and symlinkDirs against path traversal & symlink escape
  const validatedCopy: string[] = [];
  for (const rawPath of copyUntracked) {
    const check = validateRepoRelativeConfigPath(projectRoot, rawPath);
    if (!check.ok) {
      errors.push(`worktree.copyUntracked: ${check.error}`);
    } else {
      validatedCopy.push(check.normalized);
    }
  }
  const validatedSymlinks: string[] = [];
  for (const rawPath of symlinkDirs) {
    const check = validateRepoRelativeConfigPath(projectRoot, rawPath);
    if (!check.ok) {
      errors.push(`worktree.symlinkDirs: ${check.error}`);
    } else {
      validatedSymlinks.push(check.normalized);
    }
  }

  if (validatedCopy.length > 0) worktree.copyUntracked = validatedCopy;
  if (validatedSymlinks.length > 0) worktree.symlinkDirs = validatedSymlinks;
  if (Object.keys(envMap).length > 0) worktree.env = envMap;

  if (errors.length > 0) {
    return { config: null, errors };
  }

  const config: AnnaYamlConfigDTO = {
    version,
    ...(verifyCmd ? { verifyCmd } : {}),
    ...(Object.keys(worktree).length > 0 ? { worktree } : {}),
    ...(services.length > 0 ? { services } : {}),
  };
  return { config, errors: [] };
}

function assignServiceField(
  target: Partial<AnnaYamlServiceSpecDTO>,
  key: string,
  rawValue: string,
  lineNo: number,
  errors: string[],
): void {
  const val = unquoteScalar(rawValue);
  if (key === "name") {
    target.name = val;
  } else if (key === "subdomain") {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(val)) {
      errors.push(`Line ${lineNo}: invalid subdomain '${val}'`);
    } else {
      target.subdomain = val.toLowerCase();
    }
  } else if (key === "portBase" || key === "port_base" || key === "port") {
    const n = Number(val);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      errors.push(`Line ${lineNo}: invalid portBase '${val}'`);
    } else {
      target.portBase = n;
    }
  } else if (key === "protocol") {
    if (val === "http" || val === "ws") {
      target.protocol = val;
    } else {
      errors.push(`Line ${lineNo}: invalid protocol '${val}' (expected 'http' or 'ws')`);
    }
  } else if (key === "healthPath" || key === "health_path") {
    target.healthPath = val.startsWith("/") ? val : `/${val}`;
  }
}

/**
 * Reads, parses, validates, and checks the approval gate state for a project's optional `anna.yaml`.
 */
export function inspectProjectAnnaYaml(
  projectRoot: string,
  approvedSha256: string | null | undefined,
  options?: AnnaYamlParseOptions,
): AnnaYamlInspectionDTO {
  const filePath = findAnnaYamlFile(projectRoot);
  const hookScan = scanRepoAnnaHookScripts(projectRoot);
  const hookScripts = hookScan.scripts;
  const symlinkErrors = [...hookScan.symlinkErrors];
  if (filePath) {
    try {
      const lst = lstatSync(filePath);
      if (lst.isSymbolicLink()) {
        symlinkErrors.push("anna.yaml is a symbolic link (forbidden for security)");
      } else {
        const realRoot = realpathSync(projectRoot);
        const realYaml = realpathSync(filePath);
        if (!isSubPathOf(realYaml, realRoot)) {
          symlinkErrors.push("anna.yaml resolves outside project root");
        }
      }
    } catch {
      symlinkErrors.push("Failed to verify anna.yaml realpath safety");
    }
  }
  const approvedHash = approvedSha256?.trim() || null;
  if (!filePath && hookScripts.length === 0 && symlinkErrors.length === 0) {
    return {
      exists: false,
      filePath: null,
      sha256: null,
      approvedSha256: approvedHash,
      approved: false,
      requiresConfirmation: false,
      hasExecutableCommands: false,
      config: null,
      errors: [],
    };
  }
  if (symlinkErrors.length > 0) {
    return {
      exists: true,
      filePath: filePath ?? join(projectRoot, ".anna"),
      sha256: null,
      approvedSha256: approvedHash,
      approved: false,
      requiresConfirmation: false,
      hasExecutableCommands: true,
      config: null,
      errors: symlinkErrors,
    };
  }
  let raw = "";
  if (filePath) {
    try {
      raw = readFileSync(filePath, "utf8");
    } catch (err) {
      return {
        exists: true,
        filePath,
        sha256: null,
        approvedSha256: approvedHash,
        approved: false,
        requiresConfirmation: false,
        hasExecutableCommands: false,
        config: null,
        errors: [`Failed to read anna.yaml: ${err instanceof Error ? err.message : String(err)}`],
      };
    }
  }

  // P0-06: Include `.anna/setup*` and `.anna/teardown*` script contents in the SHA-256 confirmation digest!
  // When only `anna.yaml` exists (no `.anna/*` scripts), keep exact `computeAnnaYamlSha256(raw)` for compatibility.
  let sha256: string;
  if (hookScripts.length === 0) {
    sha256 = computeAnnaYamlSha256(raw);
  } else {
    const hash = createHash("sha256");
    hash.update(raw, "utf8");
    for (const rel of hookScripts) {
      hash.update(`\0HOOK:${rel}\0`, "utf8");
      try {
        hash.update(readFileSync(join(projectRoot, rel)));
      } catch {
        hash.update("<unreadable>", "utf8");
      }
    }
    sha256 = hash.digest("hex");
  }

  const parsed = filePath
    ? parseAnnaYaml(raw, projectRoot, options)
    : { config: { version: 1 } as AnnaYamlConfigDTO, errors: [] as string[] };
  const hasExecutableCommands = Boolean(
    hookScripts.length > 0 ||
      parsed.config?.verifyCmd ||
      parsed.config?.worktree?.setupCmd ||
      parsed.config?.worktree?.teardownCmd ||
      (parsed.config?.worktree?.env && Object.keys(parsed.config.worktree.env).length > 0),
  );
  const valid = parsed.config !== null && parsed.errors.length === 0;
  const approved = valid && approvedHash !== null && approvedHash === sha256;
  const requiresConfirmation = valid && !approved;

  return {
    exists: true,
    filePath: filePath ?? join(projectRoot, hookScripts[0]!),
    sha256,
    approvedSha256: approvedHash,
    approved,
    requiresConfirmation,
    hasExecutableCommands,
    config: parsed.config,
    errors: parsed.errors,
  };
}
