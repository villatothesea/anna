import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { SkillCliSyncStateDTO, SkillCliTarget } from "@anna/shared";
import type { ManagedSkillRecord } from "../db/repos/skills.repo.ts";

export interface GlobalCliSkillDirs {
  agentsHub: string; // ~/.agents/skills (shared by agy + codex)
  agyOnly: string; // ~/.gemini/config/skills
  codexOnly: string; // ~/.codex/skills
  opencodeOnly: string; // ~/.config/opencode/skills
  claudeLegacy: string; // ~/.claude/skills (read-only legacy discovery)
  builtinAgy: string; // ~/.gemini/antigravity-cli/builtin/skills
  builtinCodex: string; // ~/.codex/skills/.system
}

export function resolveGlobalCliSkillDirs(userHome: string): GlobalCliSkillDirs {
  const codexHome = process.env.CODEX_HOME?.trim()
    ? resolve(process.env.CODEX_HOME.trim())
    : join(userHome, ".codex");
  return {
    agentsHub: join(userHome, ".agents", "skills"),
    agyOnly: join(userHome, ".gemini", "config", "skills"),
    codexOnly: join(codexHome, "skills"),
    opencodeOnly: join(userHome, ".config", "opencode", "skills"),
    claudeLegacy: join(userHome, ".claude", "skills"),
    builtinAgy: join(userHome, ".gemini", "antigravity-cli", "builtin", "skills"),
    builtinCodex: join(codexHome, "skills", ".system"),
  };
}

export function normalizePathForCompare(p: string): string {
  const resolved = resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isPathInside(parentDir: string, candidatePath: string): boolean {
  const parent = normalizePathForCompare(parentDir);
  const candidate = normalizePathForCompare(candidatePath);
  if (candidate === parent) return true;
  const sep = process.platform === "win32" ? "\\" : "/";
  return candidate.startsWith(`${parent}${sep}`);
}

export function inspectLinkTarget(linkPath: string): {
  exists: boolean;
  isSymlink: boolean;
  broken: boolean;
  resolvedTarget: string | null;
} {
  let lst;
  try {
    lst = lstatSync(linkPath);
  } catch {
    return { exists: false, isSymlink: false, broken: false, resolvedTarget: null };
  }

  if (!lst.isSymbolicLink()) {
    return { exists: true, isSymlink: false, broken: false, resolvedTarget: null };
  }

  let resolvedTarget: string | null = null;
  try {
    const raw = readlinkSync(linkPath);
    resolvedTarget = resolve(dirname(linkPath), raw);
  } catch {
    resolvedTarget = null;
  }

  const targetExists = existsSync(linkPath);
  return {
    exists: true,
    isSymlink: true,
    broken: !targetExists,
    resolvedTarget,
  };
}

export function isManagedJunctionToStore(linkPath: string, skillsStoreDir: string): boolean {
  const info = inspectLinkTarget(linkPath);
  if (!info.isSymlink || !info.resolvedTarget) return false;
  return isPathInside(skillsStoreDir, info.resolvedTarget);
}

/**
 * Computes the desired global junction slot matrix for a managed skill, ensuring zero cross-CLI
 * leakage (truth table from docs/research/2026-12-17-anna-skills-manager-arch.md §2.2).
 */
export function computeDesiredGlobalSlots(skill: {
  enabled: boolean;
  scope: "global" | "targeted";
  cliTargets: readonly SkillCliTarget[];
}): {
  agentsHub: boolean;
  agyOnly: boolean;
  codexOnly: boolean;
  opencodeOnly: boolean;
} {
  if (!skill.enabled || skill.scope !== "global") {
    return { agentsHub: false, agyOnly: false, codexOnly: false, opencodeOnly: false };
  }
  const hasAgy = skill.cliTargets.includes("antigravity");
  const hasCodex = skill.cliTargets.includes("codex");
  const hasOpenCode = skill.cliTargets.includes("opencode");

  return {
    agentsHub: hasAgy && hasCodex,
    agyOnly: hasAgy && !hasCodex,
    codexOnly: !hasAgy && hasCodex,
    opencodeOnly: hasOpenCode,
  };
}

export interface SingleSkillSyncOutcome {
  repairedLinks: number;
  removedLinks: number;
  conflicts: string[];
  cliSyncStates: SkillCliSyncStateDTO[];
}

function createDirJunction(srcDir: string, dstLink: string): void {
  mkdirSync(dirname(dstLink), { recursive: true });
  symlinkSync(srcDir, dstLink, process.platform === "win32" ? "junction" : "dir");
}

function removeLinkSafely(dstLink: string): void {
  try {
    unlinkSync(dstLink);
  } catch {
    // Some Windows builds remove junctions via rmdirSync / rmSync
    rmSync(dstLink, { recursive: false, force: true });
  }
}

/**
 * Reconciles a single managed skill's NTFS junctions across active CLI directories.
 * IRON RULE: Never overwrites or deletes an unmanaged physical directory!
 */
export function syncManagedSkillJunctions(
  skill: Pick<ManagedSkillRecord, "slug" | "enabled" | "scope" | "cliTargets">,
  skillsStoreDir: string,
  cliDirs: GlobalCliSkillDirs,
): SingleSkillSyncOutcome {
  const canonicalDir = join(skillsStoreDir, skill.slug);
  const canonicalExists = existsSync(canonicalDir);
  const desired = computeDesiredGlobalSlots(skill);

  const slotMap: Array<{
    slot: keyof typeof desired;
    dir: string;
    shouldLink: boolean;
  }> = [
    { slot: "agentsHub", dir: cliDirs.agentsHub, shouldLink: desired.agentsHub && canonicalExists },
    { slot: "agyOnly", dir: cliDirs.agyOnly, shouldLink: desired.agyOnly && canonicalExists },
    { slot: "codexOnly", dir: cliDirs.codexOnly, shouldLink: desired.codexOnly && canonicalExists },
    {
      slot: "opencodeOnly",
      dir: cliDirs.opencodeOnly,
      shouldLink: desired.opencodeOnly && canonicalExists,
    },
  ];

  let repairedLinks = 0;
  let removedLinks = 0;
  const conflicts: string[] = [];
  const slotStatus = new Map<
    keyof typeof desired,
    { mode: "junction" | "missing" | "conflict"; path: string | null }
  >();

  const expectedNorm = normalizePathForCompare(canonicalDir);

  for (const item of slotMap) {
    const dst = join(item.dir, skill.slug);
    const info = inspectLinkTarget(dst);

    if (item.shouldLink) {
      if (!info.exists) {
        try {
          createDirJunction(canonicalDir, dst);
          repairedLinks++;
          slotStatus.set(item.slot, { mode: "junction", path: dst });
        } catch {
          conflicts.push(dst);
          slotStatus.set(item.slot, { mode: "conflict", path: dst });
        }
      } else if (info.isSymlink) {
        const pointsRight =
          !info.broken &&
          info.resolvedTarget !== null &&
          normalizePathForCompare(info.resolvedTarget) === expectedNorm;
        if (pointsRight) {
          slotStatus.set(item.slot, { mode: "junction", path: dst });
        } else if (info.broken || isManagedJunctionToStore(dst, skillsStoreDir)) {
          try {
            removeLinkSafely(dst);
            createDirJunction(canonicalDir, dst);
            repairedLinks++;
            slotStatus.set(item.slot, { mode: "junction", path: dst });
          } catch {
            conflicts.push(dst);
            slotStatus.set(item.slot, { mode: "conflict", path: dst });
          }
        } else {
          // Symlink pointing outside ANNA store — treat as unmanaged conflict
          conflicts.push(dst);
          slotStatus.set(item.slot, { mode: "conflict", path: dst });
        }
      } else {
        // Unmanaged physical directory — NEVER delete or overwrite!
        conflicts.push(dst);
        slotStatus.set(item.slot, { mode: "conflict", path: dst });
      }
    } else {
      // Should NOT be linked here
      if (info.exists && info.isSymlink && isManagedJunctionToStore(dst, skillsStoreDir)) {
        try {
          removeLinkSafely(dst);
          removedLinks++;
        } catch {
          // ignore locked junction
        }
      }
      slotStatus.set(item.slot, { mode: "missing", path: null });
    }
  }

  const cliSyncStates: SkillCliSyncStateDTO[] = buildManagedCliSyncStates(
    skill,
    slotStatus,
  );

  return { repairedLinks, removedLinks, conflicts, cliSyncStates };
}

function buildManagedCliSyncStates(
  skill: Pick<ManagedSkillRecord, "enabled" | "scope" | "cliTargets">,
  slotStatus: Map<
    "agentsHub" | "agyOnly" | "codexOnly" | "opencodeOnly",
    { mode: "junction" | "missing" | "conflict"; path: string | null }
  >,
): SkillCliSyncStateDTO[] {
  const targets: SkillCliTarget[] = ["antigravity", "codex", "opencode"];
  const hasAgy = skill.cliTargets.includes("antigravity");
  const hasCodex = skill.cliTargets.includes("codex");

  return targets.map((cli) => {
    const targeted = skill.cliTargets.includes(cli);
    if (!skill.enabled || !targeted) {
      return { cli, targeted, active: false, linkMode: "missing", targetPath: null };
    }
    if (skill.scope === "targeted") {
      return { cli, targeted: true, active: true, linkMode: "worktree_scoped", targetPath: null };
    }

    let status: { mode: "junction" | "missing" | "conflict"; path: string | null } | undefined;
    if (cli === "antigravity") {
      status = hasCodex ? slotStatus.get("agentsHub") : slotStatus.get("agyOnly");
    } else if (cli === "codex") {
      status = hasAgy ? slotStatus.get("agentsHub") : slotStatus.get("codexOnly");
    } else {
      status = slotStatus.get("opencodeOnly");
    }

    const mode = status?.mode ?? "missing";
    return {
      cli,
      targeted: true,
      active: mode === "junction",
      linkMode: mode,
      targetPath: status?.path ?? null,
    };
  });
}

/**
 * Inspects current on-disk junction state for a managed skill WITHOUT mutating the filesystem.
 */
export function inspectManagedSkillSyncStates(
  skill: Pick<ManagedSkillRecord, "slug" | "enabled" | "scope" | "cliTargets">,
  skillsStoreDir: string,
  cliDirs: GlobalCliSkillDirs,
): { cliSyncStates: SkillCliSyncStateDTO[]; conflictPaths: string[] } {
  const canonicalDir = join(skillsStoreDir, skill.slug);
  const expectedNorm = normalizePathForCompare(canonicalDir);
  const desired = computeDesiredGlobalSlots(skill);

  const slots: Array<{ slot: keyof typeof desired; dir: string; shouldLink: boolean }> = [
    { slot: "agentsHub", dir: cliDirs.agentsHub, shouldLink: desired.agentsHub },
    { slot: "agyOnly", dir: cliDirs.agyOnly, shouldLink: desired.agyOnly },
    { slot: "codexOnly", dir: cliDirs.codexOnly, shouldLink: desired.codexOnly },
    { slot: "opencodeOnly", dir: cliDirs.opencodeOnly, shouldLink: desired.opencodeOnly },
  ];

  const conflictPaths: string[] = [];
  const slotStatus = new Map<
    keyof typeof desired,
    { mode: "junction" | "missing" | "conflict"; path: string | null }
  >();

  for (const item of slots) {
    if (!item.shouldLink) {
      slotStatus.set(item.slot, { mode: "missing", path: null });
      continue;
    }
    const dst = join(item.dir, skill.slug);
    const info = inspectLinkTarget(dst);
    if (!info.exists) {
      slotStatus.set(item.slot, { mode: "missing", path: dst });
    } else if (
      info.isSymlink &&
      !info.broken &&
      info.resolvedTarget &&
      normalizePathForCompare(info.resolvedTarget) === expectedNorm
    ) {
      slotStatus.set(item.slot, { mode: "junction", path: dst });
    } else {
      conflictPaths.push(dst);
      slotStatus.set(item.slot, { mode: "conflict", path: dst });
    }
  }

  return {
    cliSyncStates: buildManagedCliSyncStates(skill, slotStatus),
    conflictPaths,
  };
}

/**
 * Removes all global ANNA-managed junctions pointing to `<skillsStoreDir>/<slug>`.
 * Never touches unmanaged physical directories or junctions pointing elsewhere.
 */
export function unlinkManagedGlobalJunctions(
  slug: string,
  skillsStoreDir: string,
  cliDirs: GlobalCliSkillDirs,
): number {
  let removed = 0;
  for (const dir of [cliDirs.agentsHub, cliDirs.agyOnly, cliDirs.codexOnly, cliDirs.opencodeOnly]) {
    const dst = join(dir, slug);
    if (isManagedJunctionToStore(dst, skillsStoreDir)) {
      try {
        removeLinkSafely(dst);
        removed++;
      } catch {
        // ignore locked link
      }
    }
  }
  return removed;
}

/**
 * Cleans up dangling junctions inside global CLI dirs that point into `skillsStoreDir`
 * for skills that no longer exist.
 */
export function pruneDanglingManagedJunctions(
  skillsStoreDir: string,
  cliDirs: GlobalCliSkillDirs,
): number {
  let removed = 0;
  for (const dir of [cliDirs.agentsHub, cliDirs.agyOnly, cliDirs.codexOnly, cliDirs.opencodeOnly]) {
    if (!existsSync(dir)) continue;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const dst = join(dir, name);
      const info = inspectLinkTarget(dst);
      if (info.isSymlink && info.broken && info.resolvedTarget && isPathInside(skillsStoreDir, info.resolvedTarget)) {
        try {
          removeLinkSafely(dst);
          removed++;
        } catch {
          // ignore
        }
      }
    }
  }
  return removed;
}

// ============================================================================
// Worktree Zero-Git-Pollution Targeted Skill Injection (`.git/info/exclude`)
// ============================================================================

const EXCLUDE_BEGIN = "# >>> ANNA-MANAGED-SKILLS (DO NOT EDIT) >>>";
const EXCLUDE_END = "# <<< ANNA-MANAGED-SKILLS <<<";
const WORKTREE_SKILLS_MANIFEST_REL = ".anna-managed-skills.json";

function resolveGitCommonDir(repoOrWorktreePath: string): string | null {
  const dotGit = join(repoOrWorktreePath, ".git");
  if (!existsSync(dotGit)) return null;
  try {
    const st = lstatSync(dotGit);
    if (st.isDirectory()) return dotGit;
    if (st.isFile()) {
      const raw = readFileSync(dotGit, "utf8").trim();
      const match = raw.match(/^gitdir:\s*(.+)$/i);
      if (!match?.[1]) return null;
      const gitDir = resolve(repoOrWorktreePath, match[1].trim());
      const commonDirFile = join(gitDir, "commondir");
      if (existsSync(commonDirFile)) {
        const rel = readFileSync(commonDirFile, "utf8").trim();
        return resolve(gitDir, rel);
      }
      return gitDir;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Idempotently maintains the ANNA-MANAGED-SKILLS block in `<gitCommonDir>/info/exclude`
 * without ever modifying version-controlled `.gitignore`.
 */
export function updateGitInfoExcludeForSkills(
  repoOrWorktreePath: string,
  slugs: readonly string[],
): boolean {
  const commonDir = resolveGitCommonDir(repoOrWorktreePath);
  if (!commonDir) return false;

  const infoDir = join(commonDir, "info");
  const excludePath = join(infoDir, "exclude");
  try {
    mkdirSync(infoDir, { recursive: true });
    let existing = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";

    // Merge existing slugs in block so parallel worktrees don't clobber each other's exclusions
    const blockRe = new RegExp(
      `${EXCLUDE_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${EXCLUDE_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\r?\\n?`,
      "m",
    );
    const prevBlock = existing.match(blockRe)?.[0] ?? "";
    const mergedSlugs = new Set<string>();
    for (const line of prevBlock.split(/\r?\n/)) {
      const m = line.match(/^\/\.(?:agents|opencode|codex)\/skills\/([^/]+)\/?$/);
      if (m?.[1]) mergedSlugs.add(m[1]);
    }
    for (const slug of slugs) {
      if (slug.trim()) mergedSlugs.add(slug.trim());
    }

    const sortedSlugs = Array.from(mergedSlugs).sort();
    const lines = [EXCLUDE_BEGIN, `/${WORKTREE_SKILLS_MANIFEST_REL}`];
    for (const slug of sortedSlugs) {
      lines.push(`/.agents/skills/${slug}`);
      lines.push(`/.agents/skills/${slug}/`);
      lines.push(`/.opencode/skills/${slug}`);
      lines.push(`/.opencode/skills/${slug}/`);
    }
    lines.push(EXCLUDE_END);
    const newBlock = `${lines.join("\n")}\n`;

    if (blockRe.test(existing)) {
      existing = existing.replace(blockRe, newBlock);
    } else {
      const sep = existing.length > 0 && !existing.endsWith("\n") ? "\n\n" : existing.length > 0 ? "\n" : "";
      existing = `${existing}${sep}${newBlock}`;
    }

    writeFileSync(excludePath, existing, "utf8");
    return true;
  } catch {
    return false;
  }
}

export interface WorktreeSkillMountItem {
  slug: string;
  canonicalDir: string;
  cliTargets: SkillCliTarget[];
}

/**
 * Mounts targeted ANNA-managed skills into a Worker Worktree via NTFS junctions and registers
 * them in `<gitCommonDir>/info/exclude` for 0 Git untracked pollution.
 */
export function mountWorktreeManagedSkills(
  worktreePath: string,
  skills: readonly WorktreeSkillMountItem[],
  skillsStoreDir: string,
): { mountedPaths: string[]; excludedSlugs: string[] } {
  if (!existsSync(worktreePath) || skills.length === 0) {
    return { mountedPaths: [], excludedSlugs: [] };
  }

  const mountedPaths: string[] = [];
  const excludedSlugs: string[] = [];

  for (const skill of skills) {
    if (!existsSync(skill.canonicalDir)) continue;
    const mountRoots: string[] = [join(worktreePath, ".agents", "skills")];
    if (skill.cliTargets.includes("opencode")) {
      mountRoots.push(join(worktreePath, ".opencode", "skills"));
    }

    let anyMounted = false;
    for (const root of mountRoots) {
      const dst = join(root, skill.slug);
      const info = inspectLinkTarget(dst);
      if (!info.exists) {
        try {
          createDirJunction(skill.canonicalDir, dst);
          mountedPaths.push(dst);
          anyMounted = true;
        } catch {
          // non-fatal
        }
      } else if (info.isSymlink && isManagedJunctionToStore(dst, skillsStoreDir)) {
        mountedPaths.push(dst);
        anyMounted = true;
      }
    }
    if (anyMounted) {
      excludedSlugs.push(skill.slug);
    }
  }

  if (excludedSlugs.length > 0) {
    updateGitInfoExcludeForSkills(worktreePath, excludedSlugs);
    try {
      const manifestPath = join(worktreePath, WORKTREE_SKILLS_MANIFEST_REL);
      writeFileSync(
        manifestPath,
        JSON.stringify({ skillsStoreDir, slugs: excludedSlugs, mountedPaths }, null, 2),
        "utf8",
      );
    } catch {
      // non-fatal
    }
  }

  return { mountedPaths, excludedSlugs };
}

/**
 * Unlinks all ANNA-managed skill junctions from a worktree (before diff/merge/teardown/GC).
 * Mirrors `unlinkNodeModulesJunctionIfPresent` so Git and `rmSync` never choke on junctions.
 */
export function unlinkWorktreeManagedSkills(worktreePath: string, skillsStoreDir?: string): number {
  if (!worktreePath || !existsSync(worktreePath)) return 0;
  let removed = 0;

  const manifestPath = join(worktreePath, WORKTREE_SKILLS_MANIFEST_REL);
  let storeDir = skillsStoreDir;
  let recordedPaths: string[] = [];

  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        skillsStoreDir?: string;
        mountedPaths?: string[];
      };
      if (!storeDir && typeof parsed.skillsStoreDir === "string") {
        storeDir = parsed.skillsStoreDir;
      }
      if (Array.isArray(parsed.mountedPaths)) {
        recordedPaths = parsed.mountedPaths.filter((p): p is string => typeof p === "string");
      }
    } catch {
      // ignore corrupted manifest
    }
    try {
      rmSync(manifestPath, { force: true });
    } catch {
      // ignore
    }
  }

  for (const dst of recordedPaths) {
    const info = inspectLinkTarget(dst);
    if (info.isSymlink && (!storeDir || isManagedJunctionToStore(dst, storeDir))) {
      try {
        removeLinkSafely(dst);
        removed++;
      } catch {
        // ignore
      }
    }
  }

  // Fallback scan of .agents/skills and .opencode/skills for any symlink pointing into storeDir
  if (storeDir) {
    for (const relRoot of [join(".agents", "skills"), join(".opencode", "skills")]) {
      const absRoot = join(worktreePath, relRoot);
      if (!existsSync(absRoot)) continue;
      let names: string[];
      try {
        names = readdirSync(absRoot);
      } catch {
        continue;
      }
      for (const name of names) {
        const dst = join(absRoot, name);
        if (isManagedJunctionToStore(dst, storeDir)) {
          try {
            removeLinkSafely(dst);
            removed++;
          } catch {
            // ignore
          }
        }
      }
    }
  }

  return removed;
}
