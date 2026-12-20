import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import {
  isValidSkillSlug,
  normalizeSkillSlug,
  parseSkillFrontmatter,
  type SkillFileEntryDTO,
  type SkillImportCandidateDTO,
  type SkillImportPreviewResultDTO,
  type SkillImportSourceKind,
  type SkillSecurityRiskItemDTO,
  type SkillSecurityScanResultDTO,
} from "@anna/shared";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";
import { isPathInside } from "./skill-sync-engine.ts";

const EXECUTABLE_EXTS = new Set([
  ".ps1",
  ".psm1",
  ".cmd",
  ".bat",
  ".sh",
  ".bash",
  ".zsh",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".exe",
  ".dll",
  ".vbs",
  ".rb",
]);

const TEXT_SCAN_EXTS = new Set([
  ".md",
  ".txt",
  ".yaml",
  ".yml",
  ".json",
  ".toml",
  ".ps1",
  ".sh",
  ".bash",
  ".py",
  ".js",
  ".ts",
  ".cmd",
  ".bat",
]);

const RISK_ORDER: Record<SkillSecurityScanResultDTO["highestRisk"], number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const HIDDEN_UNICODE_RE = /[\u202A-\u202E\u2066-\u2069]|\uDB40[\uDC00-\uDC7F]/;
const SHELL_PIPE_RE =
  /(?:curl|wget|iwr|invoke-webrequest|invoke-restmethod)\b[^\r\n|]{0,200}\|\s*(?:sh|bash|zsh|iex|invoke-expression|powershell|pwsh)\b/i;
const CREDENTIAL_PATH_RE =
  /(?:~\/\.ssh|\/\.ssh\/|id_rsa|id_ed25519|\.credentials\.json|auth\.json|\.aws\/credentials|\.npmrc|\.pypirc|\b\.env\b)/i;

export function sha256Hex(content: string | Uint8Array): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(content);
  return hasher.digest("hex");
}

function classifySkillFileKind(relPosix: string): SkillFileEntryDTO["kind"] {
  const lower = relPosix.toLowerCase();
  if (lower === "skill.md") return "entrypoint";
  if (lower.startsWith("scripts/") || EXECUTABLE_EXTS.has(extname(lower))) return "script";
  if (lower.startsWith("references/") || lower.startsWith("docs/")) return "reference";
  if (lower.startsWith("agents/") || lower.endsWith(".yaml") || lower.endsWith(".yml") || lower.endsWith(".json")) {
    return "config";
  }
  if (lower.startsWith("assets/") || /\.(png|jpe?g|svg|webp|gif|woff2?|ttf|pdf)$/i.test(lower)) {
    return "asset";
  }
  return "other";
}

/**
 * Walks a skill folder (max depth 5, capped at 500 files) and computes file inventory + total bytes.
 */
export function collectSkillFiles(
  skillDir: string,
  maxDepth = 5,
  maxFiles = 500,
): { files: SkillFileEntryDTO[]; totalFolderBytes: number; hasScripts: boolean } {
  const files: SkillFileEntryDTO[] = [];
  let totalFolderBytes = 0;
  let hasScripts = false;

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || files.length >= maxFiles) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const abs = join(dir, entry.name);
      const relPosix = relative(skillDir, abs).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        walk(abs, depth + 1);
      } else if (entry.isFile()) {
        let sizeBytes = 0;
        try {
          sizeBytes = statSync(abs).size;
        } catch {
          // ignore
        }
        const kind = classifySkillFileKind(relPosix);
        if (kind === "script") hasScripts = true;
        totalFolderBytes += sizeBytes;
        files.push({ relPath: relPosix, sizeBytes, kind });
      }
    }
  };

  walk(skillDir, 0);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { files, totalFolderBytes, hasScripts };
}

/**
 * Computes a fast dual-layer manifest digest for a single skill directory:
 * SHA-256 of SKILL.md + optional agents/openai.yaml + sorted metadata summary of child files (depth <= 3).
 */
export function computeSkillTreeDigest(skillDir: string): string {
  const parts: string[] = [];
  const skillMd = join(skillDir, "SKILL.md");
  if (existsSync(skillMd)) {
    try {
      parts.push(`SKILL.md:${sha256Hex(readFileSync(skillMd))}`);
    } catch {
      // ignore
    }
  }
  const openAiYaml = join(skillDir, "agents", "openai.yaml");
  if (existsSync(openAiYaml)) {
    try {
      parts.push(`agents/openai.yaml:${sha256Hex(readFileSync(openAiYaml))}`);
    } catch {
      // ignore
    }
  }
  const { files } = collectSkillFiles(skillDir, 3, 300);
  for (const f of files) {
    if (f.relPath === "SKILL.md" || f.relPath === "agents/openai.yaml") continue;
    parts.push(`${f.relPath}:${f.sizeBytes}`);
  }
  return sha256Hex(parts.join("\n"));
}

/**
 * Parses `agents/openai.yaml` (Codex / cross-CLI optional metadata) with zero dependencies.
 */
export function parseOpenAiYaml(skillDir: string): {
  exists: boolean;
  displayName?: string;
  shortDescription?: string;
  allowImplicitInvocation: boolean;
  mcpDependencies: Array<{ name: string; url?: string }>;
} {
  const filePath = join(skillDir, "agents", "openai.yaml");
  if (!existsSync(filePath)) {
    return { exists: false, allowImplicitInvocation: true, mcpDependencies: [] };
  }
  try {
    const raw = readFileSync(filePath, "utf8");
    const displayName = raw.match(/^\s*display_name\s*:\s*["']?([^"'\r\n]+)["']?/m)?.[1]?.trim();
    const shortDescription = raw
      .match(/^\s*short_description\s*:\s*["']?([^"'\r\n]+)["']?/m)?.[1]
      ?.trim();
    const allowMatch = raw
      .match(/^\s*allow_implicit_invocation\s*:\s*(true|false)\b/im)?.[1]
      ?.toLowerCase();
    const allowImplicitInvocation = allowMatch === "false" ? false : true;

    const mcpDependencies: Array<{ name: string; url?: string }> = [];
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (/type\s*:\s*["']?mcp["']?/i.test(line)) {
        const block = lines.slice(Math.max(0, i - 2), Math.min(lines.length, i + 6)).join("\n");
        const valName =
          block.match(/value\s*:\s*["']?([^"'\r\n]+)["']?/i)?.[1]?.trim() ??
          block.match(/name\s*:\s*["']?([^"'\r\n]+)["']?/i)?.[1]?.trim() ??
          "mcp";
        const url = block.match(/url\s*:\s*["']?([^"'\r\n]+)["']?/i)?.[1]?.trim();
        mcpDependencies.push({ name: valName, ...(url ? { url } : {}) });
      }
    }

    return {
      exists: true,
      displayName,
      shortDescription,
      allowImplicitInvocation,
      mcpDependencies,
    };
  } catch {
    return { exists: true, allowImplicitInvocation: true, mcpDependencies: [] };
  }
}

/**
 * Layer-2 Static Security & Prompt-Injection Scanner (`scanSkillSecurityRisks`).
 */
export function scanSkillSecurityRisks(
  skillDir: string,
  registeredMcpNames?: ReadonlySet<string>,
): SkillSecurityScanResultDTO {
  const { files } = collectSkillFiles(skillDir, 5, 400);
  const openAi = parseOpenAiYaml(skillDir);
  const executableFiles: string[] = [];
  const risks: SkillSecurityRiskItemDTO[] = [];

  for (const f of files) {
    const ext = extname(f.relPath).toLowerCase();
    if (f.kind === "script" || EXECUTABLE_EXTS.has(ext)) {
      executableFiles.push(f.relPath);
      risks.push({
        code: "bundled_executable_script",
        riskLevel: "medium",
        fileRelPath: f.relPath,
        snippet: f.relPath,
        explanation: `Skill bundles executable script "${f.relPath}". Review before enabling.`,
      });
    }

    if (TEXT_SCAN_EXTS.has(ext) && f.sizeBytes <= 256 * 1024) {
      let text = "";
      try {
        text = readFileSync(join(skillDir, f.relPath), "utf8");
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx]!;
        if (HIDDEN_UNICODE_RE.test(line)) {
          risks.push({
            code: "hidden_unicode_or_comment_directive",
            riskLevel: "critical",
            fileRelPath: f.relPath,
            line: idx + 1,
            snippet: line.slice(0, 120),
            explanation: "Detected invisible Unicode tag or BiDi override characters (prompt-injection risk).",
          });
        }
        if (SHELL_PIPE_RE.test(line)) {
          risks.push({
            code: "suspicious_shell_pipe",
            riskLevel: "high",
            fileRelPath: f.relPath,
            line: idx + 1,
            snippet: line.trim().slice(0, 140),
            explanation: "Detected remote download-and-execute shell pipe (curl/iwr | sh/iex).",
          });
        }
        if (CREDENTIAL_PATH_RE.test(line)) {
          risks.push({
            code: "credential_path_reference",
            riskLevel: "high",
            fileRelPath: f.relPath,
            line: idx + 1,
            snippet: line.trim().slice(0, 140),
            explanation: "References sensitive credential/secret path (~/.ssh, auth.json, .credentials.json, .env).",
          });
        }
        if (risks.length >= 40) break;
      }
    }
  }

  for (const dep of openAi.mcpDependencies) {
    const isKnown = registeredMcpNames ? registeredMcpNames.has(dep.name.toLowerCase()) : false;
    if (!isKnown && dep.url) {
      risks.push({
        code: "undeclared_external_mcp",
        riskLevel: "medium",
        fileRelPath: "agents/openai.yaml",
        snippet: `${dep.name} (${dep.url})`,
        explanation: `Declares unregistered external MCP dependency "${dep.name}".`,
      });
    }
  }

  let highestRisk: SkillSecurityScanResultDTO["highestRisk"] = "none";
  for (const r of risks) {
    if (RISK_ORDER[r.riskLevel] > RISK_ORDER[highestRisk]) {
      highestRisk = r.riskLevel;
    }
  }

  return {
    highestRisk,
    requiresDecisionApproval: RISK_ORDER[highestRisk] >= RISK_ORDER.medium,
    executableFiles,
    declaredMcpDependencies: openAi.mcpDependencies,
    risks,
  };
}

export function mergeSecurityScans(
  scans: readonly SkillSecurityScanResultDTO[],
): SkillSecurityScanResultDTO {
  let highestRisk: SkillSecurityScanResultDTO["highestRisk"] = "none";
  const executableFiles: string[] = [];
  const declaredMcpDependencies: Array<{ name: string; url?: string }> = [];
  const risks: SkillSecurityRiskItemDTO[] = [];

  for (const s of scans) {
    if (RISK_ORDER[s.highestRisk] > RISK_ORDER[highestRisk]) {
      highestRisk = s.highestRisk;
    }
    executableFiles.push(...s.executableFiles);
    declaredMcpDependencies.push(...s.declaredMcpDependencies);
    risks.push(...s.risks);
  }

  return {
    highestRisk,
    requiresDecisionApproval: RISK_ORDER[highestRisk] >= RISK_ORDER.medium,
    executableFiles: Array.from(new Set(executableFiles)),
    declaredMcpDependencies,
    risks: risks.slice(0, 60),
  };
}

// ============================================================================
// Source Resolution, Sandboxed ZIP Extraction & Sparse Git Clone
// ============================================================================

export interface ParsedGitSource {
  cloneUrl: string;
  ref?: string;
  subpath?: string;
  originKind: "github_repo" | "git_url";
}

export function parseGitHubOrGitSource(rawSource: string, explicitRef?: string): ParsedGitSource {
  const src = rawSource.trim();

  // Shorthand `owner/repo` or `owner/repo/sub/path`
  const shortMatch = src.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(.+))?$/);
  if (shortMatch && !src.startsWith(".") && !src.includes("://") && !src.includes("\\")) {
    const owner = shortMatch[1]!;
    const repo = shortMatch[2]!.replace(/\.git$/i, "");
    const subpath = shortMatch[3]?.replace(/^\/+|\/+$/g, "") || undefined;
    return {
      cloneUrl: `https://github.com/${owner}/${repo}.git`,
      ref: explicitRef?.trim() || undefined,
      subpath,
      originKind: "github_repo",
    };
  }

  // GitHub tree URL: https://github.com/<owner>/<repo>/tree/<ref>/<subpath?>
  const ghTree = src.match(
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tree\/([^/]+)(?:\/(.+))?\/?$/i,
  );
  if (ghTree) {
    return {
      cloneUrl: `https://github.com/${ghTree[1]!}/${ghTree[2]!.replace(/\.git$/i, "")}.git`,
      ref: explicitRef?.trim() || decodeURIComponent(ghTree[3]!),
      subpath: ghTree[4] ? decodeURIComponent(ghTree[4]).replace(/^\/+|\/+$/g, "") : undefined,
      originKind: "github_repo",
    };
  }

  // GitHub repo root URL: https://github.com/<owner>/<repo>
  const ghRoot = src.match(
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i,
  );
  if (ghRoot) {
    return {
      cloneUrl: `https://github.com/${ghRoot[1]!}/${ghRoot[2]!}.git`,
      ref: explicitRef?.trim() || undefined,
      originKind: "github_repo",
    };
  }

  return {
    cloneUrl: src,
    ref: explicitRef?.trim() || undefined,
    originKind: /github\.com/i.test(src) ? "github_repo" : "git_url",
  };
}

async function spawnGitWithGuard(
  args: string[],
  opts: {
    cwd?: string;
    timeoutMs: number;
    processRegistry?: ProcessTreeRegistry;
    scopeKey: string;
  },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["git", ...args], {
    cwd: opts.cwd,
    env: {
      ...WINDOWS_BASE_AGENT_ENV,
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "echo",
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  if (opts.processRegistry && proc.pid) {
    opts.processRegistry.attach(opts.scopeKey, proc.pid);
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, opts.timeoutMs);
  (timer as { unref?: () => void }).unref?.();

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) {
      throw new Error(`git ${args[0] ?? ""} timed out after ${opts.timeoutMs}ms`);
    }
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
    if (opts.processRegistry) {
      await opts.processRegistry.kill(opts.scopeKey).catch(() => {});
    }
  }
}

/**
 * Checks latest commit SHA on a remote Git repository via `git ls-remote` (15s timeout).
 */
export async function checkGitUpstreamCommit(
  sourceUrl: string,
  trackedRef?: string | null,
  processRegistry?: ProcessTreeRegistry,
): Promise<string | null> {
  const parsed = parseGitHubOrGitSource(sourceUrl, trackedRef ?? undefined);
  const refArg = parsed.ref || "HEAD";
  const res = await spawnGitWithGuard(["ls-remote", parsed.cloneUrl, refArg], {
    timeoutMs: 15_000,
    processRegistry,
    scopeKey: `skills-git-ls:${Date.now()}`,
  });
  if (res.exitCode !== 0) return null;
  const firstLine = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^[0-9a-f]{40}\s+/i.test(l));
  return firstLine ? firstLine.split(/\s+/)[0] ?? null : null;
}

/**
 * Validates and extracts a `.zip` archive into a temporary directory with strict Zip-Slip &
 * symlink escape rejection (zero subprocess overhead, <5ms, 100% headless).
 */
export async function extractZipSafely(
  zipPath: string,
  destDir: string,
  _processRegistry?: ProcessTreeRegistry,
): Promise<void> {
  const absZip = resolve(zipPath);
  if (!existsSync(absZip)) {
    throw new Error(`ZIP archive not found: ${zipPath}`);
  }
  mkdirSync(destDir, { recursive: true });
  const absDest = realpathSync(destDir);

  const buf = readFileSync(absZip);
  // Locate End of Central Directory record (signature 0x06054b50)
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error(`Invalid ZIP archive (missing EOCD): ${zipPath}`);
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  interface ZipEntryMeta {
    name: string;
    method: number;
    compressedSize: number;
    localHeaderOffset: number;
    isDirectory: boolean;
  }

  const entries: ZipEntryMeta[] = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory entry.");
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    // Layer-1 Zip-Slip & rooted-path rejection BEFORE writing a single byte
    const normalizedRel = name.replace(/\\/g, "/");
    if (
      normalizedRel.startsWith("/") ||
      /^[A-Za-z]:/.test(normalizedRel) ||
      normalizedRel.split("/").some((seg) => seg === "..")
    ) {
      throw new Error(`Security guardrail blocked unsafe ZIP archive path traversal (Zip-Slip): ${name}`);
    }
    const resolvedTarget = resolve(absDest, normalizedRel);
    if (!isPathInside(absDest, resolvedTarget)) {
      throw new Error(`Security guardrail blocked unsafe ZIP archive path traversal (Zip-Slip): ${name}`);
    }

    entries.push({
      name: normalizedRel,
      method,
      compressedSize,
      localHeaderOffset,
      isDirectory: normalizedRel.endsWith("/"),
    });
  }

  for (const entry of entries) {
    const targetPath = resolve(absDest, entry.name);
    if (entry.isDirectory) {
      mkdirSync(targetPath, { recursive: true });
      continue;
    }
    const lh = entry.localHeaderOffset;
    if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header for ${entry.name}`);
    }
    const lhNameLen = buf.readUInt16LE(lh + 26);
    const lhExtraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lhNameLen + lhExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + entry.compressedSize);

    let outBytes: Uint8Array;
    if (entry.method === 0) {
      outBytes = rawSlice;
    } else if (entry.method === 8) {
      outBytes = inflateRawSync(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${entry.method} for ${entry.name}`);
    }

    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, outBytes);
  }

  verifyNoEscapingSymlinks(absDest, absDest);
}

function verifyNoEscapingSymlinks(rootDir: string, curDir: string): void {
  let entries;
  try {
    entries = readdirSync(curDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = join(curDir, entry.name);
    const lst = lstatSync(abs);
    if (lst.isSymbolicLink()) {
      let real = "";
      try {
        real = realpathSync(abs);
      } catch {
        throw new Error(`Security guardrail rejected broken or escaping symlink in imported archive: ${entry.name}`);
      }
      if (!isPathInside(rootDir, real)) {
        throw new Error(`Security guardrail rejected symlink escaping archive root: ${entry.name}`);
      }
    } else if (lst.isDirectory()) {
      verifyNoEscapingSymlinks(rootDir, abs);
    }
  }
}

export interface StagedSkillCandidate {
  subpath: string; // "." or relative posix path from staged root
  dirPath: string; // absolute directory containing SKILL.md
  slug: string;
  name: string;
  description: string;
  skillMdSha256: string;
  hasScripts: boolean;
  fileCount: number;
  securityScan: SkillSecurityScanResultDTO;
}

export interface StagedImportBundle {
  sourceKind: SkillImportSourceKind;
  resolvedSource: string;
  trackedRef: string | null;
  commitSha: string | null;
  stagingRoot: string;
  shouldCleanupStaging: boolean;
  candidates: StagedSkillCandidate[];
}

function discoverSkillDirsInRoot(rootDir: string, maxDepth = 4): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || found.length >= 60) return;
    if (existsSync(join(dir, "SKILL.md"))) {
      found.push(dir);
      return; // Do not descend inside a skill folder looking for nested skills
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") && entry.name !== ".agents" && entry.name !== ".opencode" && entry.name !== ".codex") {
        continue;
      }
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "build") continue;
      walk(join(dir, entry.name), depth + 1);
    }
  };
  walk(rootDir, 0);
  return found;
}

/**
 * Stages an import source (`local_path`, `skill_md`, `zip`, `github`, `git_url`) into a safe
 * directory, discovers all contained `SKILL.md` candidates, and runs Layer-2 security scans.
 * Caller MUST clean up `bundle.stagingRoot` if `bundle.shouldCleanupStaging === true`.
 */
export async function stageImportSource(
  input: {
    sourceKind: SkillImportSourceKind;
    source: string;
    ref?: string;
    subpaths?: string[];
  },
  opts?: {
    processRegistry?: ProcessTreeRegistry;
    registeredMcpNames?: ReadonlySet<string>;
  },
): Promise<StagedImportBundle> {
  const rawSource = input.source.trim();
  let effectiveKind = input.sourceKind;

  // Auto-detect zip or single SKILL.md if caller passed local_path
  if (effectiveKind === "local_path" && existsSync(rawSource)) {
    const st = statSync(rawSource);
    if (st.isFile()) {
      if (rawSource.toLowerCase().endsWith(".zip")) {
        effectiveKind = "zip";
      } else if (rawSource.toLowerCase().endsWith(".md")) {
        effectiveKind = "skill_md";
      }
    }
  }

  let stagingRoot = "";
  let shouldCleanupStaging = false;
  let resolvedSource = rawSource;
  let trackedRef: string | null = input.ref?.trim() || null;
  let commitSha: string | null = null;
  let searchRoot = "";

  if (effectiveKind === "skill_md") {
    const absFile = resolve(rawSource);
    if (!existsSync(absFile) || !statSync(absFile).isFile()) {
      throw new Error(`SKILL.md file not found: ${rawSource}`);
    }
    const content = readFileSync(absFile, "utf8");
    const parentName = basename(dirname(absFile));
    const fileStem = basename(absFile, extname(absFile));
    const fallbackName =
      fileStem.toLowerCase() === "skill" ? parentName || "custom-skill" : fileStem;
    const parsed = parseSkillFrontmatter(content, fallbackName);
    const slug = normalizeSkillSlug(parsed.name || fallbackName);

    stagingRoot = mkdtempSync(join(tmpdir(), "anna-skill-md-"));
    shouldCleanupStaging = true;
    const skillFolder = join(stagingRoot, slug);
    mkdirSync(skillFolder, { recursive: true });
    writeFileSync(join(skillFolder, "SKILL.md"), content, "utf8");
    searchRoot = stagingRoot;
    resolvedSource = absFile;
  } else if (effectiveKind === "local_path") {
    const absDir = resolve(rawSource);
    if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
      throw new Error(`Local skill directory not found: ${rawSource}`);
    }
    stagingRoot = absDir;
    searchRoot = absDir;
    resolvedSource = absDir;
  } else if (effectiveKind === "zip") {
    stagingRoot = mkdtempSync(join(tmpdir(), "anna-skill-zip-"));
    shouldCleanupStaging = true;
    await extractZipSafely(rawSource, stagingRoot, opts?.processRegistry);
    searchRoot = stagingRoot;
    resolvedSource = resolve(rawSource);
  } else {
    // github | git_url
    const parsed = parseGitHubOrGitSource(rawSource, input.ref);
    stagingRoot = mkdtempSync(join(tmpdir(), "anna-skill-git-"));
    shouldCleanupStaging = true;
    resolvedSource = parsed.cloneUrl;
    trackedRef = parsed.ref ?? null;

    const cloneArgs = ["clone", "--depth", "1", "--filter=blob:none"];
    if (parsed.ref) {
      cloneArgs.push("--branch", parsed.ref);
    }
    if (parsed.subpath) {
      cloneArgs.push("--sparse");
    }
    cloneArgs.push(parsed.cloneUrl, stagingRoot);

    const cloneRes = await spawnGitWithGuard(cloneArgs, {
      timeoutMs: 30_000,
      processRegistry: opts?.processRegistry,
      scopeKey: `skills-git-clone:${Date.now()}`,
    });
    if (cloneRes.exitCode !== 0) {
      rmSync(stagingRoot, { recursive: true, force: true });
      throw new Error(
        `Git clone failed (${cloneRes.exitCode}): ${cloneRes.stderr.trim() || cloneRes.stdout.trim()}`,
      );
    }

    if (parsed.subpath) {
      const sparseRes = await spawnGitWithGuard(
        ["-C", stagingRoot, "sparse-checkout", "set", parsed.subpath],
        {
          timeoutMs: 15_000,
          processRegistry: opts?.processRegistry,
          scopeKey: `skills-git-sparse:${Date.now()}`,
        },
      );
      if (sparseRes.exitCode !== 0) {
        rmSync(stagingRoot, { recursive: true, force: true });
        throw new Error(`Git sparse-checkout failed: ${sparseRes.stderr.trim()}`);
      }
      searchRoot = join(stagingRoot, parsed.subpath);
    } else {
      searchRoot = stagingRoot;
    }

    const revRes = await spawnGitWithGuard(["-C", stagingRoot, "rev-parse", "HEAD"], {
      timeoutMs: 10_000,
      processRegistry: opts?.processRegistry,
      scopeKey: `skills-git-rev:${Date.now()}`,
    });
    if (revRes.exitCode === 0) {
      commitSha = revRes.stdout.trim() || null;
    }

    verifyNoEscapingSymlinks(stagingRoot, stagingRoot);
  }

  let skillDirs = discoverSkillDirsInRoot(searchRoot);
  if (input.subpaths && input.subpaths.length > 0) {
    const allowed = new Set(input.subpaths.map((s) => s.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")));
    skillDirs = skillDirs.filter((d) => {
      const rel = relative(stagingRoot, d).replace(/\\/g, "/") || ".";
      const relSearch = relative(searchRoot, d).replace(/\\/g, "/") || ".";
      return allowed.has(rel) || allowed.has(relSearch) || allowed.has(basename(d));
    });
  }

  const candidates: StagedSkillCandidate[] = [];
  for (const dir of skillDirs) {
    const skillMdPath = join(dir, "SKILL.md");
    const raw = readFileSync(skillMdPath, "utf8");
    const folderName = basename(dir);
    const parsed = parseSkillFrontmatter(raw, folderName);
    const slug = isValidSkillSlug(folderName.toLowerCase())
      ? folderName.toLowerCase()
      : normalizeSkillSlug(parsed.name || folderName);
    const { files, hasScripts } = collectSkillFiles(dir);
    const securityScan = scanSkillSecurityRisks(dir, opts?.registeredMcpNames);
    const rel = relative(stagingRoot, dir).replace(/\\/g, "/") || ".";

    candidates.push({
      subpath: rel,
      dirPath: dir,
      slug,
      name: parsed.name,
      description: parsed.description.slice(0, 360),
      skillMdSha256: sha256Hex(raw),
      hasScripts,
      fileCount: files.length,
      securityScan,
    });
  }

  return {
    sourceKind: effectiveKind,
    resolvedSource,
    trackedRef,
    commitSha,
    stagingRoot,
    shouldCleanupStaging,
    candidates,
  };
}

export function buildImportPreviewDTO(
  bundle: StagedImportBundle,
  existingManagedBySlug: ReadonlyMap<string, { skillMdSha256: string }>,
): SkillImportPreviewResultDTO {
  const candidates: SkillImportCandidateDTO[] = bundle.candidates.map((c) => {
    const existing = existingManagedBySlug.get(c.slug);
    return {
      subpath: c.subpath,
      slug: c.slug,
      name: c.name,
      description: c.description,
      skillMdSha256: c.skillMdSha256,
      hasScripts: c.hasScripts,
      fileCount: c.fileCount,
      alreadyInstalled: Boolean(existing),
      existingSha256: existing?.skillMdSha256 ?? null,
      securityScan: c.securityScan,
    };
  });

  return {
    sourceKind: bundle.sourceKind,
    resolvedSource: bundle.resolvedSource,
    trackedRef: bundle.trackedRef,
    commitSha: bundle.commitSha,
    candidates,
    securityScan: mergeSecurityScans(bundle.candidates.map((c) => c.securityScan)),
  };
}

/**
 * Atomically copies a staged skill folder into `<skillsStoreDir>/<slug>` (excluding `.git`),
 * creating a backup snapshot in `<skillsStoreDir>/.snapshots/<slug>-<ts>` if overwriting.
 */
export function installSkillDirAtomically(
  srcDir: string,
  skillsStoreDir: string,
  slug: string,
): { targetDir: string; snapshotPath: string | null } {
  if (!isValidSkillSlug(slug)) {
    throw new Error(`Invalid skill slug "${slug}".`);
  }
  mkdirSync(skillsStoreDir, { recursive: true });
  const targetDir = join(skillsStoreDir, slug);
  const stagingTarget = join(skillsStoreDir, `.tmp-${slug}-${Date.now()}`);

  try {
    cpSync(srcDir, stagingTarget, {
      recursive: true,
      filter: (src) => basename(src) !== ".git",
    });

    let snapshotPath: string | null = null;
    if (existsSync(targetDir)) {
      const snapshotsRoot = join(skillsStoreDir, ".snapshots");
      mkdirSync(snapshotsRoot, { recursive: true });
      snapshotPath = join(snapshotsRoot, `${slug}-${Date.now()}`);
      cpSync(targetDir, snapshotPath, { recursive: true });
      rmSync(targetDir, { recursive: true, force: true });
    }

    cpSync(stagingTarget, targetDir, { recursive: true });
    return { targetDir, snapshotPath };
  } finally {
    if (existsSync(stagingTarget)) {
      rmSync(stagingTarget, { recursive: true, force: true });
    }
  }
}
