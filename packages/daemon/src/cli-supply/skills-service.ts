import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  ACTIVE_SKILL_CLI_TARGETS,
  BUILTIN_ORCHESTRATION_SKILLS,
  buildSkillMarkdownDocument,
  emptySkillBindings,
  isBuiltinSkillSource,
  isProjectSkillSource,
  isValidSkillSlug,
  normalizeSkillBindings,
  normalizeSkillCliTargets,
  normalizeSkillSlug,
  normalizeSkillTags,
  parseSkillFrontmatter,
  type ParsedSkillFrontmatter,
  type SkillBindingsDTO,
  type SkillCatalogEntryDTO,
  type SkillCatalogSnapshotDTO,
  type SkillCliSyncStateDTO,
  type SkillCliTarget,
  type SkillDetailDTO,
  type SkillDuplicateLocationDTO,
  type SkillGroupDTO,
  type SkillHealthIssueDTO,
  type SkillImportPreviewResultDTO,
  type SkillImportSourceKind,
  type SkillItemDTO,
  type SkillOriginKind,
  type SkillReloadResultDTO,
  type SkillScope,
  type SkillSource,
  type SkillUpdateCheckItemDTO,
} from "@anna/shared";
import type { Repositories } from "../db/repos/index.ts";
import type { ManagedSkillRecord } from "../db/repos/skills.repo.ts";
import type { EventJournal } from "../db/event-journal.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import {
  buildImportPreviewDTO,
  checkGitUpstreamCommit,
  collectSkillFiles,
  computeSkillTreeDigest,
  installSkillDirAtomically,
  parseOpenAiYaml,
  scanSkillSecurityRisks,
  sha256Hex,
  stageImportSource,
} from "./skill-importer.ts";
import {
  inspectLinkTarget,
  inspectManagedSkillSyncStates,
  isManagedJunctionToStore,
  normalizePathForCompare,
  pruneDanglingManagedJunctions,
  resolveGlobalCliSkillDirs,
  syncManagedSkillJunctions,
  unlinkManagedGlobalJunctions,
  type GlobalCliSkillDirs,
  type WorktreeSkillMountItem,
} from "./skill-sync-engine.ts";

interface CachedSkillFileMeta {
  mtimeMs: number;
  size: number;
  sha256: string;
  parsed: ParsedSkillFrontmatter;
  hasScripts: boolean;
  openAi: ReturnType<typeof parseOpenAiYaml>;
}

interface RawScannedCandidate {
  source: SkillSource;
  slug: string;
  dirPath: string;
  skillMdPath: string;
  isJunction: boolean;
  brokenJunction: boolean;
  resolvedTarget: string | null;
  meta: CachedSkillFileMeta | null;
}

export interface SkillsServiceOptions {
  skillsDir?: string;
  annaHome?: string;
  userHomeOverride?: string;
  journal?: EventJournal;
  processRegistry?: ProcessTreeRegistry;
  onCatalogHashChanged?: (
    catalogHash: string,
    opts?: { forceReloadIdle?: boolean },
  ) => Promise<{ reloadedScopeKeys: string[]; markedRunningScopeKeys: string[] }> | void;
}

function quickHasScripts(skillDir: string): boolean {
  const scriptsDir = join(skillDir, "scripts");
  if (!existsSync(scriptsDir)) return false;
  try {
    return readdirSync(scriptsDir).length > 0;
  } catch {
    return false;
  }
}

function computeDirBytesCapped(dirPath: string, maxFiles = 300): number {
  let total = 0;
  let seen = 0;
  const walk = (d: string, depth: number) => {
    if (depth > 4 || seen >= maxFiles) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (seen >= maxFiles) break;
      if (e.name === ".git" || e.name === "node_modules") continue;
      const abs = join(d, e.name);
      if (e.isDirectory()) {
        walk(abs, depth + 1);
      } else if (e.isFile()) {
        seen++;
        try {
          total += statSync(abs).size;
        } catch {
          // ignore
        }
      }
    }
  };
  walk(dirPath, 0);
  return total;
}

function defaultCliSyncStatesForExternal(
  source: SkillSource,
  canonicalPath: string,
  enabled: boolean,
  duplicateSources: ReadonlySet<SkillSource>,
): SkillCliSyncStateDTO[] {
  const allSources = new Set<SkillSource>([source, ...duplicateSources]);
  const builtin = isBuiltinSkillSource(source);

  const visibleInAgy =
    allSources.has("global-agents") ||
    allSources.has("global-agy") ||
    allSources.has("project-agents") ||
    allSources.has("builtin-agy") ||
    allSources.has("builtin");
  const visibleInCodex =
    allSources.has("global-agents") ||
    allSources.has("global-codex") ||
    allSources.has("project-agents") ||
    allSources.has("project-codex") ||
    allSources.has("builtin-codex");
  const visibleInOpenCode =
    allSources.has("global-opencode") ||
    allSources.has("global-agents") ||
    allSources.has("project-opencode") ||
    allSources.has("project-agents");

  const mapState = (cli: SkillCliTarget, visible: boolean): SkillCliSyncStateDTO => ({
    cli,
    targeted: visible,
    active: enabled && visible,
    linkMode: !visible ? "missing" : builtin ? "builtin" : "physical",
    targetPath: visible ? canonicalPath : null,
  });

  return [
    mapState("antigravity", visibleInAgy),
    mapState("codex", visibleInCodex),
    mapState("opencode", visibleInOpenCode),
  ];
}

export class SkillsService {
  private readonly repos: Repositories;
  private readonly userHomeOverride?: string;
  private readonly explicitSkillsDir?: string;
  private readonly journal?: EventJournal;
  private readonly processRegistry?: ProcessTreeRegistry;
  private readonly onCatalogHashChanged?: SkillsServiceOptions["onCatalogHashChanged"];

  private readonly fileCache = new Map<string, CachedSkillFileMeta>();
  private revision = 0;
  private lastCatalogHash = "";
  private lastSnapshot: SkillCatalogSnapshotDTO | null = null;
  private lastSnapshotProjectId: string | undefined;
  private lastScannedAt = 0;

  // L2 lease-scoped fs.watch state (0 idle OS handles)
  private watchers = new Map<string, FSWatcher>();
  private leaseExpiresAt: number | null = null;
  private leaseTimer: ReturnType<typeof setTimeout> | null = null;
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(repos: Repositories, optsOrHome?: string | SkillsServiceOptions) {
    this.repos = repos;
    if (typeof optsOrHome === "string") {
      this.userHomeOverride = optsOrHome;
    } else if (optsOrHome) {
      this.userHomeOverride = optsOrHome.userHomeOverride;
      this.explicitSkillsDir =
        optsOrHome.skillsDir ??
        (optsOrHome.annaHome ? join(optsOrHome.annaHome, "skills") : undefined);
      this.journal = optsOrHome.journal;
      this.processRegistry = optsOrHome.processRegistry;
      this.onCatalogHashChanged = optsOrHome.onCatalogHashChanged;
    }
  }

  public getUserHome(): string {
    return this.userHomeOverride ?? process.env.USERPROFILE ?? process.env.HOME ?? homedir();
  }

  public getSkillsDir(): string {
    if (this.explicitSkillsDir) return resolve(this.explicitSkillsDir);
    if (this.userHomeOverride) return resolve(join(this.userHomeOverride, ".anna", "skills"));
    if (process.env.ANNA_HOME?.trim()) return resolve(join(process.env.ANNA_HOME.trim(), "skills"));
    return resolve(join(this.getUserHome(), ".anna", "skills"));
  }

  public getCliDirs(): GlobalCliSkillDirs {
    return resolveGlobalCliSkillDirs(this.getUserHome());
  }

  public getActiveWatcherCount(): number {
    return this.watchers.size;
  }

  public getLastCatalogHash(): string {
    return this.lastCatalogHash;
  }

  /**
   * L1 warm/cold stat-checked SKILL.md metadata reader (~4.75ms warm for 52 skills).
   */
  private readCachedSkillMeta(
    skillMdPath: string,
    folderName: string,
    skillDir: string,
    forceRefresh: boolean,
  ): CachedSkillFileMeta | null {
    let st;
    try {
      st = statSync(skillMdPath);
    } catch {
      this.fileCache.delete(skillMdPath);
      return null;
    }

    const cached = this.fileCache.get(skillMdPath);
    if (!forceRefresh && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached;
    }

    try {
      const raw = readFileSync(skillMdPath, "utf8");
      const parsed = parseSkillFrontmatter(raw, folderName);
      const meta: CachedSkillFileMeta = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        sha256: sha256Hex(raw),
        parsed,
        hasScripts: quickHasScripts(skillDir),
        openAi: parseOpenAiYaml(skillDir),
      };
      this.fileCache.set(skillMdPath, meta);
      return meta;
    } catch {
      return null;
    }
  }

  private readSkillLockUrls(): Map<string, { sourceUrl: string; subpath?: string }> {
    const out = new Map<string, { sourceUrl: string; subpath?: string }>();
    const lockPath = join(this.getUserHome(), ".agents", ".skill-lock.json");
    if (!existsSync(lockPath)) return out;
    try {
      const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as {
        skills?: Record<string, { sourceUrl?: string; source?: string; skillPath?: string }>;
      };
      if (parsed.skills && typeof parsed.skills === "object") {
        for (const [slug, item] of Object.entries(parsed.skills)) {
          const url = item?.sourceUrl || item?.source;
          if (typeof url === "string" && url.trim()) {
            out.set(slug.toLowerCase(), {
              sourceUrl: url.trim(),
              subpath: typeof item.skillPath === "string" ? item.skillPath : undefined,
            });
          }
        }
      }
    } catch {
      // non-fatal
    }
    return out;
  }

  private scanDirectory(
    dir: string,
    source: SkillSource,
    forceRefresh: boolean,
  ): RawScannedCandidate[] {
    if (!existsSync(dir)) return [];
    const out: RawScannedCandidate[] = [];
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }

    for (const entry of names) {
      if (entry === ".trash" || entry === ".snapshots" || entry === ".system" || entry.startsWith(".tmp-")) {
        continue;
      }
      const subDir = join(dir, entry);
      const linkInfo = inspectLinkTarget(subDir);

      // Broken NTFS junction / symlink detection (never swallow silently!)
      if (linkInfo.isSymlink && linkInfo.broken) {
        out.push({
          source,
          slug: entry,
          dirPath: subDir,
          skillMdPath: join(subDir, "SKILL.md"),
          isJunction: true,
          brokenJunction: true,
          resolvedTarget: linkInfo.resolvedTarget,
          meta: null,
        });
        continue;
      }

      try {
        if (!statSync(subDir).isDirectory()) continue;
      } catch {
        continue;
      }

      const skillMdPath = join(subDir, "SKILL.md");
      if (!existsSync(skillMdPath)) continue;

      const meta = this.readCachedSkillMeta(skillMdPath, entry, subDir, forceRefresh);
      if (!meta) continue;

      out.push({
        source,
        slug: entry,
        dirPath: subDir,
        skillMdPath,
        isJunction: linkInfo.isSymlink,
        brokenJunction: false,
        resolvedTarget: linkInfo.resolvedTarget,
        meta,
      });
    }

    return out;
  }

  private computeCatalogHash(entries: readonly SkillCatalogEntryDTO[]): string {
    const fingerprint = entries
      .filter((e) => e.enabled)
      .map((e) => ({
        slug: e.slug,
        name: e.name,
        description: e.description,
        scope: e.scope,
        cliTargets: [...e.cliTargets].sort(),
        bindings: e.bindings,
        source: e.source,
      }))
      .sort((a, b) => a.slug.localeCompare(b.slug));
    return sha256Hex(JSON.stringify(fingerprint));
  }

  /**
   * Builds (or warm-validates) the full lightweight SkillCatalogSnapshotDTO.
   * Zero SKILL.md bodies included; safe for 30s SWR on Desktop and lazy remote load on Mobile.
   */
  public getCatalog(opts?: {
    projectId?: string;
    forceRefresh?: boolean;
    maxAgeMs?: number;
  }): SkillCatalogSnapshotDTO {
    const forceRefresh = Boolean(opts?.forceRefresh);
    const maxAgeMs = opts?.maxAgeMs ?? 0;
    const now = Date.now();
    if (
      !forceRefresh &&
      maxAgeMs > 0 &&
      this.lastSnapshot &&
      this.lastSnapshotProjectId === opts?.projectId &&
      now - this.lastScannedAt < maxAgeMs
    ) {
      return this.lastSnapshot;
    }

    const skillsDir = this.getSkillsDir();
    const cliDirs = this.getCliDirs();
    const managedRecords = this.repos.skills.listManaged();
    const managedBySlug = new Map<string, ManagedSkillRecord>();
    for (const rec of managedRecords) {
      managedBySlug.set(rec.slug.toLowerCase(), rec);
    }

    const overrides = this.repos.skills.listOverrides();
    const overrideByKey = new Map(overrides.map((o) => [o.canonicalKey, o]));
    const lockUrls = this.readSkillLockUrls();

    // Scan order from highest precedence to lowest
    const scanOrder: Array<{ dir: string; source: SkillSource }> = [];

    if (opts?.projectId) {
      const project = this.repos.projects.getById(opts.projectId);
      if (project && existsSync(project.rootPath)) {
        scanOrder.push(
          { dir: join(project.rootPath, ".agents", "skills"), source: "project-agents" },
          { dir: join(project.rootPath, ".codex", "skills"), source: "project-codex" },
          { dir: join(project.rootPath, ".opencode", "skills"), source: "project-opencode" },
          { dir: join(project.rootPath, ".anna", "skills"), source: "project-anna" },
          { dir: join(project.rootPath, ".claude", "skills"), source: "project-claude" },
        );
      }
    }

    scanOrder.push(
      { dir: skillsDir, source: "anna-managed" },
      { dir: cliDirs.agentsHub, source: "global-agents" },
      { dir: cliDirs.agyOnly, source: "global-agy" },
      { dir: cliDirs.codexOnly, source: "global-codex" },
      { dir: cliDirs.opencodeOnly, source: "global-opencode" },
      { dir: cliDirs.claudeLegacy, source: "global-claude" },
      { dir: cliDirs.builtinAgy, source: "builtin-agy" },
      { dir: cliDirs.builtinCodex, source: "builtin-codex" },
    );

    const allScanned: RawScannedCandidate[] = [];
    for (const target of scanOrder) {
      allScanned.push(...this.scanDirectory(target.dir, target.source, forceRefresh));
    }

    // Group scanned candidates by lowercase slug (ignoring junctions pointing into ~/.anna/skills when managed exists)
    const entries: SkillCatalogEntryDTO[] = [];
    const seenPrimaryByKey = new Map<string, SkillCatalogEntryDTO>();
    const brokenEntries: SkillCatalogEntryDTO[] = [];

    // First, materialize all DB-backed managed skills (plus any unmanaged dirs directly dropped in ~/.anna/skills)
    const managedScannedBySlug = new Map<string, RawScannedCandidate>();
    for (const c of allScanned) {
      if (c.source === "anna-managed" && !c.brokenJunction) {
        managedScannedBySlug.set(c.slug.toLowerCase(), c);
      }
    }

    // Auto-register folders manually placed into ~/.anna/skills/<slug>/
    for (const [slugLower, cand] of managedScannedBySlug.entries()) {
      if (!managedBySlug.has(slugLower) && cand.meta) {
        const created = this.repos.skills.upsertManaged({
          slug: cand.slug,
          name: cand.meta.parsed.name,
          description: cand.meta.parsed.description.slice(0, 360),
          tags: cand.meta.parsed.tags,
          originKind: "local_dir",
          skillMdSha256: cand.meta.sha256,
          hasScripts: cand.meta.hasScripts,
        });
        managedBySlug.set(slugLower, created);
      }
    }

    // Collect external scanned instances keyed by slugLower for duplicate/shadow detection
    const externalBySlug = new Map<string, RawScannedCandidate[]>();
    for (const cand of allScanned) {
      if (cand.source === "anna-managed") continue;
      if (cand.brokenJunction) {
        const key = `broken:${cand.source}:${cand.slug}`;
        brokenEntries.push({
          id: `disc:${cand.source}:${cand.slug}`,
          slug: cand.slug,
          name: cand.slug,
          description: `Dangling symlink/junction -> ${cand.resolvedTarget ?? "missing target"}`,
          managed: false,
          readOnly: false,
          enabled: false,
          source: cand.source,
          originKind: "external_discovered",
          canonicalPath: cand.dirPath,
          skillMdPath: cand.skillMdPath,
          skillMdSha256: "",
          scope: "global",
          bindings: emptySkillBindings(),
          groupId: null,
          tags: [],
          cliTargets: [],
          cliSyncStates: defaultCliSyncStatesForExternal(cand.source, cand.dirPath, false, new Set()),
          hasScripts: false,
          hasOpenAiYaml: false,
          allowImplicitInvocation: false,
          updateAvailable: false,
          duplicateLocations: [],
          healthIssues: [
            {
              code: "broken_junction",
              severity: "error",
              message: `Broken NTFS junction/symlink at ${cand.dirPath} -> ${cand.resolvedTarget ?? "missing"}`,
              affectedPaths: [cand.dirPath],
            },
          ],
          sizeBytes: 0,
          updatedAt: now,
        });
        void key;
        continue;
      }

      // Skip managed junctions pointing straight back to ~/.anna/skills/<slug>
      if (
        cand.isJunction &&
        cand.resolvedTarget &&
        isManagedJunctionToStore(cand.dirPath, skillsDir)
      ) {
        continue;
      }

      const list = externalBySlug.get(cand.slug.toLowerCase()) ?? [];
      list.push(cand);
      externalBySlug.set(cand.slug.toLowerCase(), list);
    }

    let reclaimableDuplicateBytes = 0;

    // 1. Build Managed Skill entries
    for (const rec of managedBySlug.values()) {
      const slugLower = rec.slug.toLowerCase();
      const cand = managedScannedBySlug.get(slugLower);
      const canonicalDir = join(skillsDir, rec.slug);
      const skillMdPath = join(canonicalDir, "SKILL.md");
      const meta = cand?.meta ?? null;

      const { cliSyncStates, conflictPaths } = inspectManagedSkillSyncStates(
        rec,
        skillsDir,
        cliDirs,
      );

      const healthIssues: SkillHealthIssueDTO[] = [];
      if (!meta) {
        healthIssues.push({
          code: "invalid_frontmatter",
          severity: "error",
          message: `Managed skill directory or SKILL.md is missing at ${canonicalDir}`,
          affectedPaths: [canonicalDir],
        });
      } else if (meta.parsed.invalidFrontmatter) {
        healthIssues.push({
          code: "invalid_frontmatter",
          severity: "warn",
          message: "SKILL.md frontmatter is missing name/description or has unclosed YAML delimiters.",
          affectedPaths: [skillMdPath],
        });
      }

      if (conflictPaths.length > 0) {
        healthIssues.push({
          code: "unmanaged_conflict",
          severity: "warn",
          message: `Target CLI slot occupied by unmanaged folder (${conflictPaths.length}). Adopt/dedupe to replace with junction.`,
          affectedPaths: conflictPaths,
        });
      }

      const duplicates: SkillDuplicateLocationDTO[] = [];
      const extCopies = externalBySlug.get(slugLower) ?? [];
      for (const ext of extCopies) {
        if (isBuiltinSkillSource(ext.source)) continue;
        if (!ext.meta) continue;
        const dupBytes = ext.isJunction ? 0 : computeDirBytesCapped(ext.dirPath);
        duplicates.push({
          source: ext.source,
          path: ext.dirPath,
          sha256: ext.meta.sha256,
          isJunction: ext.isJunction,
          sizeBytes: dupBytes,
        });
        if (!ext.isJunction && meta && ext.meta.sha256 === meta.sha256) {
          reclaimableDuplicateBytes += dupBytes;
          healthIssues.push({
            code: "duplicate_redundant",
            severity: "info",
            message: `Identical unmanaged copy in ${ext.source} (${ext.dirPath}). Dedupe to reclaim space.`,
            affectedPaths: [ext.dirPath],
          });
        } else if (!ext.isJunction && meta && ext.meta.sha256 !== meta.sha256) {
          healthIssues.push({
            code: "duplicate_drift",
            severity: "warn",
            message: `Unmanaged copy in ${ext.source} differs from ANNA managed copy.`,
            affectedPaths: [ext.dirPath],
          });
        }
      }

      // Sync latest parsed name/description/sha256 in memory if edited on disk
      const effectiveName = meta?.parsed.name || rec.name;
      const effectiveDesc = (meta?.parsed.description || rec.description).slice(0, 360);
      const effectiveSha = meta?.sha256 || rec.skillMdSha256;

      const entry: SkillCatalogEntryDTO = {
        id: rec.id,
        slug: rec.slug,
        name: effectiveName,
        displayName: meta?.openAi.displayName,
        description: effectiveDesc,
        shortDescription: meta?.openAi.shortDescription ?? meta?.parsed.shortDescription,
        version: meta?.parsed.version ?? null,
        homepage: meta?.parsed.homepage ?? null,
        managed: true,
        readOnly: false,
        enabled: rec.enabled,
        source: "anna-managed",
        originKind: rec.originKind,
        canonicalPath: canonicalDir,
        skillMdPath,
        skillMdSha256: effectiveSha,
        treeDigest: rec.treeDigest,
        scope: rec.scope,
        bindings: rec.bindings,
        groupId: rec.groupId,
        tags: rec.tags.length > 0 ? rec.tags : (meta?.parsed.tags ?? []),
        cliTargets: rec.cliTargets,
        cliSyncStates,
        hasScripts: meta?.hasScripts ?? rec.hasScripts,
        hasOpenAiYaml: meta?.openAi.exists ?? false,
        allowImplicitInvocation: meta?.openAi.allowImplicitInvocation ?? true,
        sourceUrl: rec.sourceUrl ?? lockUrls.get(slugLower)?.sourceUrl ?? null,
        sourceSubpath: rec.sourceSubpath ?? lockUrls.get(slugLower)?.subpath ?? null,
        trackedRef: rec.trackedRef,
        installedCommit: rec.installedCommit,
        latestUpstreamCommit: rec.latestUpstreamCommit,
        updateAvailable: Boolean(
          rec.latestUpstreamCommit &&
            rec.installedCommit &&
            rec.latestUpstreamCommit !== rec.installedCommit,
        ),
        duplicateLocations: duplicates,
        healthIssues,
        sizeBytes: meta?.size ?? 0,
        updatedAt: Math.max(rec.updatedAt, Math.floor(meta?.mtimeMs ?? 0)),
      };

      entries.push(entry);
      seenPrimaryByKey.set(`global:${slugLower}`, entry);
    }

    // 2. Build External & Project & Builtin entries
    for (const [slugLower, list] of externalBySlug.entries()) {
      // Separate project-level skills, non-builtin global skills, and builtin skills
      const projectList = list.filter((c) => isProjectSkillSource(c.source));
      const builtinList = list.filter((c) => isBuiltinSkillSource(c.source));
      const globalExtList = list.filter(
        (c) => !isProjectSkillSource(c.source) && !isBuiltinSkillSource(c.source),
      );

      // Emit project VCS skills (always shown even if a global skill shares the slug, noting override)
      if (projectList.length > 0) {
        const primary = projectList[0]!;
        if (primary.meta) {
          const canonicalKey = `${primary.source}:${primary.slug}`;
          const ov = overrideByKey.get(canonicalKey);
          const dupLocs: SkillDuplicateLocationDTO[] = projectList.slice(1).map((d) => ({
            source: d.source,
            path: d.dirPath,
            sha256: d.meta?.sha256 ?? "",
            isJunction: d.isJunction,
          }));
          const dupSources = new Set(dupLocs.map((d) => d.source));
          const issues: SkillHealthIssueDTO[] = [];
          if (primary.meta.parsed.invalidFrontmatter) {
            issues.push({
              code: "invalid_frontmatter",
              severity: "warn",
              message: "Project SKILL.md frontmatter is invalid or incomplete.",
              affectedPaths: [primary.skillMdPath],
            });
          }
          if (primary.source === "project-claude" && projectList.length === 1) {
            issues.push({
              code: "legacy_claude_only",
              severity: "info",
              message: "Only exists in legacy .claude/skills; adopt to expose to Antigravity/Codex/OpenCode.",
              affectedPaths: [primary.dirPath],
            });
          }

          entries.push({
            id: `disc:${canonicalKey}`,
            slug: primary.slug,
            name: primary.meta.parsed.name,
            displayName: primary.meta.openAi.displayName,
            description: primary.meta.parsed.description.slice(0, 360),
            shortDescription:
              primary.meta.openAi.shortDescription ?? primary.meta.parsed.shortDescription,
            version: primary.meta.parsed.version ?? null,
            homepage: primary.meta.parsed.homepage ?? null,
            managed: false,
            readOnly: true,
            enabled: ov ? ov.enabled : true,
            source: primary.source,
            originKind: "project_vcs",
            canonicalPath: primary.dirPath,
            skillMdPath: primary.skillMdPath,
            skillMdSha256: primary.meta.sha256,
            scope: "targeted",
            bindings: {
              groupIds: [],
              projectIds: opts?.projectId ? [opts.projectId] : [],
              subAgentIds: [],
            },
            groupId: ov?.groupId ?? null,
            tags: ov && ov.tags.length > 0 ? ov.tags : primary.meta.parsed.tags,
            cliTargets: ov?.cliTargets ?? [...ACTIVE_SKILL_CLI_TARGETS],
            cliSyncStates: defaultCliSyncStatesForExternal(
              primary.source,
              primary.dirPath,
              ov ? ov.enabled : true,
              dupSources,
            ),
            hasScripts: primary.meta.hasScripts,
            hasOpenAiYaml: primary.meta.openAi.exists,
            allowImplicitInvocation: primary.meta.openAi.allowImplicitInvocation,
            sourceUrl: null,
            updateAvailable: false,
            duplicateLocations: dupLocs,
            healthIssues: issues,
            sizeBytes: primary.meta.size,
            updatedAt: Math.floor(primary.meta.mtimeMs),
          });
        }
      }

      // Emit unmanaged global discovered skills (unless already folded into a managed skill above)
      if (globalExtList.length > 0 && !managedBySlug.has(slugLower)) {
        const primary = globalExtList[0]!;
        if (primary.meta) {
          const canonicalKey = `${primary.source}:${primary.slug}`;
          const ov = overrideByKey.get(canonicalKey);
          const enabled = ov ? ov.enabled : true;

          const dupLocs: SkillDuplicateLocationDTO[] = [];
          const dupSources = new Set<SkillSource>();
          const issues: SkillHealthIssueDTO[] = [];

          if (primary.meta.parsed.invalidFrontmatter) {
            issues.push({
              code: "invalid_frontmatter",
              severity: "warn",
              message: "SKILL.md frontmatter is missing name/description or malformed.",
              affectedPaths: [primary.skillMdPath],
            });
          }

          let identicalDupCount = 0;
          let driftDupCount = 0;
          let entryReclaimBytes = 0;

          for (const extra of globalExtList.slice(1)) {
            if (!extra.meta) continue;
            const extraBytes = extra.isJunction ? 0 : computeDirBytesCapped(extra.dirPath);
            dupLocs.push({
              source: extra.source,
              path: extra.dirPath,
              sha256: extra.meta.sha256,
              isJunction: extra.isJunction,
              sizeBytes: extraBytes,
            });
            dupSources.add(extra.source);
            if (!extra.isJunction) {
              if (extra.meta.sha256 === primary.meta.sha256) {
                identicalDupCount++;
                entryReclaimBytes += extraBytes;
                reclaimableDuplicateBytes += extraBytes;
              } else {
                driftDupCount++;
              }
            }
          }

          if (identicalDupCount > 0) {
            issues.push({
              code: "duplicate_redundant",
              severity: "info",
              message: `${identicalDupCount + 1} identical physical copies across CLI dirs (~${Math.max(1, Math.round(entryReclaimBytes / 1024))} KB reclaimable). Adopt & dedupe to link via junction.`,
              affectedPaths: [primary.dirPath, ...dupLocs.map((d) => d.path)],
            });
          }
          if (driftDupCount > 0) {
            issues.push({
              code: "duplicate_drift",
              severity: "warn",
              message: `Multiple diverging copies of "${primary.slug}" exist across CLI directories.`,
              affectedPaths: [primary.dirPath, ...dupLocs.map((d) => d.path)],
            });
          }

          const allGlobalSources = new Set<SkillSource>([primary.source, ...dupSources]);
          if (allGlobalSources.size === 1 && allGlobalSources.has("global-claude")) {
            issues.push({
              code: "legacy_claude_only",
              severity: "info",
              message: "Only exists in retired ~/.claude/skills (not visible to Antigravity/Codex/OpenCode). Click Adopt to migrate.",
              affectedPaths: [primary.dirPath],
            });
          }

          const lockInfo = lockUrls.get(slugLower);
          entries.push({
            id: `disc:${canonicalKey}`,
            slug: primary.slug,
            name: primary.meta.parsed.name,
            displayName: primary.meta.openAi.displayName,
            description: primary.meta.parsed.description.slice(0, 360),
            shortDescription:
              primary.meta.openAi.shortDescription ?? primary.meta.parsed.shortDescription,
            version: primary.meta.parsed.version ?? null,
            homepage: primary.meta.parsed.homepage ?? null,
            managed: false,
            readOnly: false,
            enabled,
            source: primary.source,
            originKind: "external_discovered",
            canonicalPath: primary.dirPath,
            skillMdPath: primary.skillMdPath,
            skillMdSha256: primary.meta.sha256,
            scope: "global",
            bindings: emptySkillBindings(),
            groupId: ov?.groupId ?? null,
            tags: ov && ov.tags.length > 0 ? ov.tags : primary.meta.parsed.tags,
            cliTargets: ov?.cliTargets ?? [...ACTIVE_SKILL_CLI_TARGETS],
            cliSyncStates: defaultCliSyncStatesForExternal(
              primary.source,
              primary.dirPath,
              enabled,
              dupSources,
            ),
            hasScripts: primary.meta.hasScripts,
            hasOpenAiYaml: primary.meta.openAi.exists,
            allowImplicitInvocation: primary.meta.openAi.allowImplicitInvocation,
            sourceUrl: lockInfo?.sourceUrl ?? null,
            sourceSubpath: lockInfo?.subpath ?? null,
            updateAvailable: false,
            duplicateLocations: dupLocs,
            healthIssues: issues,
            sizeBytes: primary.meta.size,
            updatedAt: Math.floor(primary.meta.mtimeMs),
          });
        }
      }

      // Emit builtin read-only skills
      for (const b of builtinList) {
        if (!b.meta) continue;
        const canonicalKey = `${b.source}:${b.slug}`;
        const ov = overrideByKey.get(canonicalKey);
        const shadowed = managedBySlug.has(slugLower) || globalExtList.length > 0;
        const issues: SkillHealthIssueDTO[] = shadowed
          ? [
              {
                code: "shadowed_by_higher",
                severity: "info",
                message: `Shadowed by higher-precedence skill "${b.slug}".`,
              },
            ]
          : [];
        entries.push({
          id: `disc:${canonicalKey}`,
          slug: b.slug,
          name: b.meta.parsed.name,
          displayName: b.meta.openAi.displayName,
          description: b.meta.parsed.description.slice(0, 360),
          shortDescription: b.meta.openAi.shortDescription ?? b.meta.parsed.shortDescription,
          version: b.meta.parsed.version ?? null,
          homepage: b.meta.parsed.homepage ?? null,
          managed: false,
          readOnly: true,
          enabled: ov ? ov.enabled : true,
          source: b.source,
          originKind: "system_builtin",
          canonicalPath: b.dirPath,
          skillMdPath: b.skillMdPath,
          skillMdSha256: b.meta.sha256,
          scope: "global",
          bindings: emptySkillBindings(),
          groupId: ov?.groupId ?? null,
          tags: ov && ov.tags.length > 0 ? ov.tags : b.meta.parsed.tags,
          cliTargets: b.source === "builtin-codex" ? ["codex"] : ["antigravity"],
          cliSyncStates: defaultCliSyncStatesForExternal(b.source, b.dirPath, true, new Set()),
          hasScripts: b.meta.hasScripts,
          hasOpenAiYaml: b.meta.openAi.exists,
          allowImplicitInvocation: b.meta.openAi.allowImplicitInvocation,
          sourceUrl: null,
          updateAvailable: false,
          duplicateLocations: [],
          healthIssues: issues,
          sizeBytes: b.meta.size,
          updatedAt: Math.floor(b.meta.mtimeMs),
        });
      }
    }

    entries.push(...brokenEntries);

    // Wave 2 N-P0-1: Expose built-in ANNA orchestration skills (`anna-advisor`, `anna-committee`, `anna-handoff`)
    for (const def of BUILTIN_ORCHESTRATION_SKILLS) {
      const slugLower = def.slug.toLowerCase();
      if (entries.some((e) => e.slug.toLowerCase() === slugLower)) continue;
      const canonicalKey = `builtin:${def.slug}`;
      const ov = overrideByKey.get(canonicalKey);
      const mdSha = sha256Hex(def.fullGuideMd);
      entries.push({
        id: `disc:${canonicalKey}`,
        slug: def.slug,
        name: def.slug,
        displayName: def.name,
        description: def.description,
        shortDescription: def.description,
        version: "2.0.0",
        homepage: null,
        managed: false,
        readOnly: true,
        enabled: ov ? ov.enabled : true,
        source: "builtin",
        originKind: "system_builtin",
        canonicalPath: `builtin://${def.slug}`,
        skillMdPath: `builtin://${def.slug}/SKILL.md`,
        skillMdSha256: mdSha,
        scope: "global",
        bindings: emptySkillBindings(),
        groupId: ov?.groupId ?? null,
        tags: ov && ov.tags.length > 0 ? ov.tags : ["orchestration", "builtin"],
        cliTargets: ["antigravity", "codex", "opencode"],
        cliSyncStates: defaultCliSyncStatesForExternal("builtin", `builtin://${def.slug}`, true, new Set()),
        hasScripts: false,
        hasOpenAiYaml: false,
        allowImplicitInvocation: true,
        sourceUrl: null,
        updateAvailable: false,
        duplicateLocations: [],
        healthIssues: [],
        sizeBytes: Buffer.byteLength(def.fullGuideMd, "utf8"),
        updatedAt: now,
      });
    }

    // Deterministic sort: managed first, then project, then global discovered, then builtin; alpha within group
    const rankOf = (e: SkillCatalogEntryDTO): number => {
      if (e.managed) return 0;
      if (isProjectSkillSource(e.source)) return 1;
      if (!isBuiltinSkillSource(e.source)) return 2;
      return 3;
    };
    entries.sort((a, b) => {
      const ra = rankOf(a);
      const rb = rankOf(b);
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });

    const groups = this.repos.skills.listGroups();
    const tagSet = new Map<string, string>();
    for (const e of entries) {
      for (const t of e.tags) {
        const lower = t.toLowerCase();
        if (!tagSet.has(lower)) tagSet.set(lower, t);
      }
    }
    const allTags = Array.from(tagSet.values()).sort((a, b) => a.localeCompare(b));

    const nextHash = this.computeCatalogHash(entries);
    if (nextHash !== this.lastCatalogHash) {
      this.revision++;
      this.lastCatalogHash = nextHash;
    }

    const summary = {
      total: entries.length,
      enabled: entries.filter((e) => e.enabled).length,
      managed: entries.filter((e) => e.managed).length,
      updatesAvailable: entries.filter((e) => e.updateAvailable).length,
      issuesCount: entries.filter((e) => e.healthIssues.length > 0).length,
      reclaimableDuplicateBytes,
    };

    const snapshot: SkillCatalogSnapshotDTO = {
      revision: this.revision,
      catalogHash: nextHash,
      annaSkillsDir: skillsDir,
      entries,
      groups,
      allTags,
      summary,
      scannedAt: now,
    };

    this.lastSnapshot = snapshot;
    this.lastSnapshotProjectId = opts?.projectId;
    this.lastScannedAt = now;
    void seenPrimaryByKey;
    return snapshot;
  }

  /**
   * Backwards-compatible `skills.list` used by ChatView `/` slash popover and existing tests.
   * Excludes disabled entries and broken junctions, deduplicates by lowercase name, and returns
   * clean block-parsed descriptions.
   */
  public list(projectId?: string): SkillItemDTO[] {
    const catalog = this.getCatalog({ projectId });
    const seen = new Set<string>();
    const results: SkillItemDTO[] = [];

    // Prefer project skills over global/managed over builtin
    const ordered = [...catalog.entries].sort((a, b) => {
      const p = (e: SkillCatalogEntryDTO) =>
        isProjectSkillSource(e.source) ? 0 : e.managed ? 1 : !isBuiltinSkillSource(e.source) ? 2 : 3;
      const diff = p(a) - p(b);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name);
    });

    for (const entry of ordered) {
      if (!entry.enabled) continue;
      if (entry.healthIssues.some((h) => h.code === "broken_junction")) continue;
      const key = entry.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        id: entry.managed ? `${entry.source}:${entry.name}` : `${entry.source}:${entry.name}`,
        name: entry.name,
        description: entry.description,
        source: entry.source,
        path: entry.skillMdPath,
        slug: entry.slug,
        groupId: entry.groupId,
        tags: entry.tags,
      });
    }

    return results.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Finds a catalog entry by id, slug, or name.
   */
  public findEntry(skillIdOrSlug: string, projectId?: string): SkillCatalogEntryDTO | null {
    const catalog = this.getCatalog({ projectId });
    const q = skillIdOrSlug.trim();
    const qLower = q.toLowerCase();
    return (
      catalog.entries.find((e) => e.id === q) ??
      catalog.entries.find((e) => e.slug.toLowerCase() === qLower && e.managed) ??
      catalog.entries.find((e) => e.slug.toLowerCase() === qLower) ??
      catalog.entries.find((e) => e.name.toLowerCase() === qLower) ??
      null
    );
  }

  /**
   * On-demand full skill inspection (`skills.inspect`): returns full SKILL.md body, file list,
   * total folder bytes, and Layer-2 security scan report.
   */
  public inspect(skillId: string, projectId?: string): SkillDetailDTO {
    const entry = this.findEntry(skillId, projectId);
    if (!entry) {
      throw new Error(`Skill "${skillId}" not found.`);
    }

    let rawMd = "";
    const builtinDef =
      entry.source === "builtin"
        ? BUILTIN_ORCHESTRATION_SKILLS.find((s) => s.slug.toLowerCase() === entry.slug.toLowerCase())
        : undefined;
    if (builtinDef) {
      rawMd = builtinDef.fullGuideMd;
    } else if (existsSync(entry.skillMdPath)) {
      rawMd = readFileSync(entry.skillMdPath, "utf8");
    }
    const parsed = parseSkillFrontmatter(rawMd, entry.slug);
    const maxPreviewChars = 256 * 1024;
    const bodyMd =
      rawMd.length > maxPreviewChars
        ? `${rawMd.slice(0, maxPreviewChars)}\n\n<!-- truncated at 256 KiB -->`
        : rawMd;

    const { files, totalFolderBytes } = existsSync(entry.canonicalPath)
      ? collectSkillFiles(entry.canonicalPath)
      : { files: [], totalFolderBytes: 0 };

    const registeredMcps = new Set(
      this.repos.externalMcpServers.list().map((s) => s.name.toLowerCase()),
    );
    const securityScan = existsSync(entry.canonicalPath)
      ? scanSkillSecurityRisks(entry.canonicalPath, registeredMcps)
      : {
          highestRisk: "none" as const,
          requiresDecisionApproval: false,
          executableFiles: [],
          declaredMcpDependencies: [],
          risks: [],
        };

    return {
      entry,
      bodyMd,
      rawFrontmatter: parsed.rawFrontmatter,
      files,
      totalFolderBytes,
      securityScan,
    };
  }

  /**
   * Previews candidates from a local folder, single SKILL.md, ZIP archive, or GitHub/Git repo
   * WITHOUT writing anything to ~/.anna/skills/.
   */
  public async previewImport(input: {
    sourceKind: SkillImportSourceKind;
    source: string;
    ref?: string;
    subpaths?: string[];
  }): Promise<SkillImportPreviewResultDTO> {
    const registeredMcps = new Set(
      this.repos.externalMcpServers.list().map((s) => s.name.toLowerCase()),
    );
    const bundle = await stageImportSource(input, {
      processRegistry: this.processRegistry,
      registeredMcpNames: registeredMcps,
    });
    try {
      const existingMap = new Map(
        this.repos.skills.listManaged().map((m) => [m.slug.toLowerCase(), m]),
      );
      return buildImportPreviewDTO(bundle, existingMap);
    } finally {
      if (bundle.shouldCleanupStaging && existsSync(bundle.stagingRoot)) {
        rmSync(bundle.stagingRoot, { recursive: true, force: true });
      }
    }
  }

  /**
   * Imports one or more skills from local folder / single SKILL.md / ZIP / GitHub / Git into
   * `~/.anna/skills/<slug>/`, syncs NTFS junctions, and triggers L3 catalog broadcast & warm pool check.
   */
  public async importSkills(input: {
    sourceKind: SkillImportSourceKind;
    source: string;
    ref?: string;
    selectedSubpaths?: string[];
    scope?: SkillScope;
    bindings?: Partial<SkillBindingsDTO>;
    groupId?: string | null;
    tags?: string[];
    cliTargets?: SkillCliTarget[];
    dedupeExisting?: boolean;
    trustFingerprint?: string | null;
  }): Promise<{ imported: SkillCatalogEntryDTO[]; catalog: SkillCatalogSnapshotDTO }> {
    const registeredMcps = new Set(
      this.repos.externalMcpServers.list().map((s) => s.name.toLowerCase()),
    );
    const bundle = await stageImportSource(
      {
        sourceKind: input.sourceKind,
        source: input.source,
        ref: input.ref,
        subpaths: input.selectedSubpaths,
      },
      {
        processRegistry: this.processRegistry,
        registeredMcpNames: registeredMcps,
      },
    );

    const skillsDir = this.getSkillsDir();
    const cliDirs = this.getCliDirs();
    const prevHash = this.lastCatalogHash;

    try {
      if (bundle.candidates.length === 0) {
        throw new Error(`No valid SKILL.md found in source: ${input.source}`);
      }

      const originKind: SkillOriginKind =
        bundle.sourceKind === "github"
          ? "github_repo"
          : bundle.sourceKind === "git_url"
            ? "git_url"
            : bundle.sourceKind === "zip"
              ? "zip_archive"
              : bundle.sourceKind === "skill_md"
                ? "skill_md"
                : "local_dir";

      const importedIds: string[] = [];

      for (const cand of bundle.candidates) {
        const { targetDir } = installSkillDirAtomically(cand.dirPath, skillsDir, cand.slug);
        const treeDigest = computeSkillTreeDigest(targetDir);

        const rec = this.repos.skills.upsertManaged({
          slug: cand.slug,
          name: cand.name,
          description: cand.description,
          enabled: true,
          scope: input.scope ?? "global",
          bindings: input.bindings,
          cliTargets: input.cliTargets ?? [...ACTIVE_SKILL_CLI_TARGETS],
          groupId: input.groupId,
          tags: input.tags,
          originKind,
          sourceUrl: bundle.resolvedSource,
          sourceSubpath: cand.subpath === "." ? null : cand.subpath,
          trackedRef: bundle.trackedRef,
          installedCommit: bundle.commitSha,
          latestUpstreamCommit: bundle.commitSha,
          skillMdSha256: cand.skillMdSha256,
          treeDigest,
          hasScripts: cand.hasScripts,
          trustFingerprint: input.trustFingerprint ?? `${cand.skillMdSha256}:${treeDigest}`,
        });

        if (input.dedupeExisting) {
          this.replaceMatchingExternalPhysicalCopiesWithTrash(rec.slug, cand.skillMdSha256);
        }
        syncManagedSkillJunctions(rec, skillsDir, cliDirs);
        importedIds.push(rec.id);
      }

      const catalog = await this.finalizeMutation(prevHash);
      const imported = catalog.entries.filter((e) => importedIds.includes(e.id));
      return { imported, catalog };
    } finally {
      if (bundle.shouldCleanupStaging && existsSync(bundle.stagingRoot)) {
        rmSync(bundle.stagingRoot, { recursive: true, force: true });
      }
    }
  }

  /**
   * Authors a new managed SKILL.md (and optional references/*.md) directly in ~/.anna/skills/<slug>.
   */
  public async createSkill(input: {
    slug?: string;
    name: string;
    description: string;
    bodyMd: string;
    references?: Record<string, string>;
    scope?: SkillScope;
    bindings?: Partial<SkillBindingsDTO>;
    groupId?: string | null;
    tags?: string[];
    cliTargets?: SkillCliTarget[];
    originKind?: SkillOriginKind;
  }): Promise<{ created: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }> {
    const rawSlug = input.slug?.trim() || input.name;
    const slug = normalizeSkillSlug(rawSlug);
    if (!isValidSkillSlug(slug)) {
      throw new Error(`Invalid skill slug: "${rawSlug}"`);
    }
    if (this.repos.skills.getManagedBySlug(slug)) {
      throw new Error(`Managed skill with slug "${slug}" already exists.`);
    }

    const skillsDir = this.getSkillsDir();
    const targetDir = join(skillsDir, slug);
    mkdirSync(targetDir, { recursive: true });

    const doc = buildSkillMarkdownDocument({
      name: input.name,
      description: input.description,
      bodyMd: input.bodyMd,
      tags: input.tags,
    });
    const skillMdPath = join(targetDir, "SKILL.md");
    writeFileSync(skillMdPath, doc, "utf8");

    if (input.references) {
      this.writeSafeReferences(targetDir, input.references);
    }

    const prevHash = this.lastCatalogHash;
    const sha = sha256Hex(doc);
    const treeDigest = computeSkillTreeDigest(targetDir);
    const rec = this.repos.skills.upsertManaged({
      slug,
      name: input.name.trim(),
      description: input.description.trim().slice(0, 360),
      enabled: true,
      scope: input.scope ?? "global",
      bindings: input.bindings,
      cliTargets: input.cliTargets ?? [...ACTIVE_SKILL_CLI_TARGETS],
      groupId: input.groupId ?? null,
      tags: input.tags ?? [],
      originKind: input.originKind ?? "agent_authored",
      skillMdSha256: sha,
      treeDigest,
      hasScripts: quickHasScripts(targetDir),
    });

    syncManagedSkillJunctions(rec, skillsDir, this.getCliDirs());
    const catalog = await this.finalizeMutation(prevHash);
    const created = catalog.entries.find((e) => e.id === rec.id)!;
    return { created, catalog };
  }

  /**
   * Updates metadata, bodyMd, references, enabled state, scope, bindings, cliTargets, groupId, or tags.
   * For read-only skills (builtin / project_vcs), rejects body/name/description edits with READ_ONLY_SKILL
   * while still allowing non-destructive groupId / tags / enabled metadata overrides where appropriate.
   */
  public async updateSkill(input: {
    skillId: string;
    name?: string;
    description?: string;
    bodyMd?: string;
    references?: Record<string, string>;
    enabled?: boolean;
    scope?: SkillScope;
    bindings?: Partial<SkillBindingsDTO>;
    groupId?: string | null;
    tags?: string[];
    cliTargets?: SkillCliTarget[];
  }): Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }> {
    const existing = this.findEntry(input.skillId);
    if (!existing) {
      throw new Error(`Skill "${input.skillId}" not found.`);
    }

    const wantsContentEdit =
      input.name !== undefined ||
      input.description !== undefined ||
      input.bodyMd !== undefined ||
      input.references !== undefined;

    if (existing.readOnly && wantsContentEdit) {
      throw new Error(`READ_ONLY_SKILL: Cannot modify content of read-only skill "${existing.slug}".`);
    }

    const prevHash = this.lastCatalogHash;

    if (!existing.managed) {
      // Non-destructive override in external_skill_overrides
      if (wantsContentEdit) {
        throw new Error(
          `Unmanaged external skill "${existing.slug}" must be adopted into ~/.anna/skills/ before editing SKILL.md.`,
        );
      }
      const canonicalKey = `${existing.source}:${existing.slug}`;
      this.repos.skills.upsertOverride(canonicalKey, {
        enabled: input.enabled,
        cliTargets: input.cliTargets,
        groupId: input.groupId,
        tags: input.tags,
      });
      const catalog = await this.finalizeMutation(prevHash);
      const updated = catalog.entries.find((e) => e.id === existing.id) ?? existing;
      return { updated, catalog };
    }

    const rec = this.repos.skills.getManagedById(existing.id);
    if (!rec) {
      throw new Error(`Managed skill record "${existing.id}" not found.`);
    }

    const skillsDir = this.getSkillsDir();
    const targetDir = join(skillsDir, rec.slug);
    let nextSha = rec.skillMdSha256;
    let nextTreeDigest = rec.treeDigest;

    if (wantsContentEdit) {
      // Backup existing folder to .snapshots before modifying
      if (existsSync(targetDir)) {
        const snapRoot = join(skillsDir, ".snapshots");
        mkdirSync(snapRoot, { recursive: true });
        try {
          cpSync(targetDir, join(snapRoot, `${rec.slug}-${Date.now()}`), { recursive: true });
        } catch {
          // non-fatal backup
        }
      } else {
        mkdirSync(targetDir, { recursive: true });
      }

      const skillMdPath = join(targetDir, "SKILL.md");
      const currentRaw = existsSync(skillMdPath) ? readFileSync(skillMdPath, "utf8") : "";
      const currentParsed = parseSkillFrontmatter(currentRaw, rec.slug);

      const nextName = input.name?.trim() || currentParsed.name || rec.name;
      const nextDesc = input.description?.trim() || currentParsed.description || rec.description;
      const nextBody = input.bodyMd !== undefined ? input.bodyMd : currentParsed.bodyMd;
      const nextTags = input.tags !== undefined ? input.tags : rec.tags;

      const doc = buildSkillMarkdownDocument({
        name: nextName,
        description: nextDesc,
        bodyMd: nextBody,
        version: currentParsed.version,
        tags: nextTags,
      });
      writeFileSync(skillMdPath, doc, "utf8");
      if (input.references) {
        this.writeSafeReferences(targetDir, input.references);
      }
      nextSha = sha256Hex(doc);
      nextTreeDigest = computeSkillTreeDigest(targetDir);
    }

    const updatedRec = this.repos.skills.updateManaged(rec.id, {
      name: input.name !== undefined ? input.name.trim() : undefined,
      description: input.description !== undefined ? input.description.trim().slice(0, 360) : undefined,
      enabled: input.enabled,
      scope: input.scope,
      bindings: input.bindings ? normalizeSkillBindings(input.bindings) : undefined,
      cliTargets: input.cliTargets ? normalizeSkillCliTargets(input.cliTargets) : undefined,
      groupId: input.groupId,
      tags: input.tags !== undefined ? normalizeSkillTags(input.tags) : undefined,
      skillMdSha256: nextSha,
      treeDigest: nextTreeDigest,
      hasScripts: existsSync(targetDir) ? quickHasScripts(targetDir) : rec.hasScripts,
    })!;

    syncManagedSkillJunctions(updatedRec, skillsDir, this.getCliDirs());

    // Note: if only bodyMd changed (name/description/enabled/scope/targets untouched), catalogHash stays identical
    // so warm ACP processes are NOT evicted (0ms live update, 100% KV-cache hit!).
    const catalog = await this.finalizeMutation(prevHash);
    const updated = catalog.entries.find((e) => e.id === updatedRec.id)!;
    return { updated, catalog };
  }

  /**
   * One-click adoption & deduplication: migrates an unmanaged external physical skill
   * (e.g. from ~/.claude/skills, ~/.agents/skills, ~/.config/opencode/skills) into
   * `~/.anna/skills/<slug>/`, moves duplicate physical copies safely to `.trash/adopted-*`,
   * and links active CLIs via 0-byte NTFS junctions.
   */
  public async adoptExternal(input: {
    skillId: string;
    dedupeDuplicates?: boolean;
    cliTargets?: SkillCliTarget[];
    groupId?: string | null;
    tags?: string[];
  }): Promise<{
    adopted: SkillCatalogEntryDTO;
    reclaimedBytes: number;
    catalog: SkillCatalogSnapshotDTO;
  }> {
    const entry = this.findEntry(input.skillId);
    if (!entry) {
      throw new Error(`Skill "${input.skillId}" not found.`);
    }
    if (isBuiltinSkillSource(entry.source)) {
      throw new Error(`READ_ONLY_SKILL: Built-in skill "${entry.slug}" cannot be adopted.`);
    }

    const skillsDir = this.getSkillsDir();
    const cliDirs = this.getCliDirs();
    const prevHash = this.lastCatalogHash;
    const dedupe = input.dedupeDuplicates !== false;
    let reclaimedBytes = 0;

    const slug = isValidSkillSlug(entry.slug.toLowerCase())
      ? entry.slug.toLowerCase()
      : normalizeSkillSlug(entry.slug);

    if (!entry.managed) {
      // Copy canonical entity into ~/.anna/skills/<slug> first (atomic, never lose source before copy completes)
      installSkillDirAtomically(entry.canonicalPath, skillsDir, slug);
    }

    const canonicalDir = join(skillsDir, slug);
    const skillMdRaw = readFileSync(join(canonicalDir, "SKILL.md"), "utf8");
    const parsed = parseSkillFrontmatter(skillMdRaw, slug);
    const sha = sha256Hex(skillMdRaw);
    const treeDigest = computeSkillTreeDigest(canonicalDir);

    const rec = this.repos.skills.upsertManaged({
      slug,
      name: parsed.name,
      description: parsed.description.slice(0, 360),
      enabled: entry.enabled,
      scope: "global",
      cliTargets: input.cliTargets ?? [...ACTIVE_SKILL_CLI_TARGETS],
      groupId: input.groupId !== undefined ? input.groupId : entry.groupId,
      tags: input.tags !== undefined ? input.tags : entry.tags,
      originKind: "local_dir",
      sourceUrl: entry.sourceUrl ?? entry.canonicalPath,
      sourceSubpath: entry.sourceSubpath ?? null,
      skillMdSha256: sha,
      treeDigest,
      hasScripts: quickHasScripts(canonicalDir),
    });

    if (dedupe) {
      const trashRoot = join(skillsDir, ".trash");
      mkdirSync(trashRoot, { recursive: true });

      // Candidate external physical copies to archive & replace with junctions (NEVER delete project_vcs!)
      const candidatePaths = new Set<string>();
      if (!entry.managed && !isProjectSkillSource(entry.source)) {
        candidatePaths.add(entry.canonicalPath);
      }
      for (const dup of entry.duplicateLocations) {
        if (!dup.isJunction && !isProjectSkillSource(dup.source) && !isBuiltinSkillSource(dup.source)) {
          candidatePaths.add(dup.path);
        }
      }
      // Also check active CLI slots for physical copies matching this slug
      for (const dir of [cliDirs.agentsHub, cliDirs.agyOnly, cliDirs.codexOnly, cliDirs.opencodeOnly]) {
        const slot = join(dir, slug);
        const info = inspectLinkTarget(slot);
        if (info.exists && !info.isSymlink) {
          candidatePaths.add(slot);
        }
      }

      const canonicalNorm = normalizePathForCompare(canonicalDir);
      for (const extPath of candidatePaths) {
        if (normalizePathForCompare(extPath) === canonicalNorm) continue;
        const info = inspectLinkTarget(extPath);
        if (!info.exists || info.isSymlink) continue;

        // Keep legacy ~/.claude/skills copy untouched unless explicitly same active CLI slot,
        // OR if it is a duplicate physical copy — move safely to .trash so it's 100% reversible
        const bytes = computeDirBytesCapped(extPath);
        const trashDest = join(trashRoot, `dedupe-${slug}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
        try {
          renameSync(extPath, trashDest);
          reclaimedBytes += bytes;
        } catch {
          try {
            cpSync(extPath, trashDest, { recursive: true });
            rmSync(extPath, { recursive: true, force: true });
            reclaimedBytes += bytes;
          } catch {
            // ignore locked external folder
          }
        }
      }
    }

    // Now create clean 0-byte NTFS junctions for target CLIs
    syncManagedSkillJunctions(rec, skillsDir, cliDirs);

    // Clean up old external override row if present
    if (!entry.managed) {
      this.repos.skills.deleteOverride(`${entry.source}:${entry.slug}`);
    }

    const catalog = await this.finalizeMutation(prevHash);
    const adopted = catalog.entries.find((e) => e.id === rec.id)!;
    return { adopted, reclaimedBytes, catalog };
  }

  /**
   * Repairs NTFS junctions for one or all managed skills and prunes dangling managed links.
   */
  public async syncAll(skillId?: string): Promise<{
    repairedLinks: number;
    removedDangling: number;
    catalog: SkillCatalogSnapshotDTO;
  }> {
    const skillsDir = this.getSkillsDir();
    const cliDirs = this.getCliDirs();
    const prevHash = this.lastCatalogHash;

    let repairedLinks = 0;
    const managed = this.repos.skills.listManaged();
    const subset = skillId
      ? managed.filter((m) => m.id === skillId || m.slug.toLowerCase() === skillId.toLowerCase())
      : managed;

    for (const rec of subset) {
      const outcome = syncManagedSkillJunctions(rec, skillsDir, cliDirs);
      repairedLinks += outcome.repairedLinks;
    }
    const removedDangling = pruneDanglingManagedJunctions(skillsDir, cliDirs);

    const catalog = await this.finalizeMutation(prevHash);
    return { repairedLinks, removedDangling, catalog };
  }

  /**
   * One-click full or single-skill hot-reload without restarting ANNA:
   * - Forces fresh SHA-256 disk check
   * - Reconciles NTFS junctions
   * - Evicts idle ACP warm sessions (never interrupts running sessions!)
   * - Broadcasts transient `skills.catalogUpdated` to Desktop & Mobile UI
   */
  public async reload(opts?: {
    skillId?: string;
    forceRefresh?: boolean;
  }): Promise<SkillReloadResultDTO> {
    const prevHash = this.lastCatalogHash;
    if (opts?.forceRefresh !== false) {
      if (opts?.skillId) {
        const found = this.findEntry(opts.skillId);
        if (found) this.fileCache.delete(found.skillMdPath);
      } else {
        this.fileCache.clear();
      }
    }

    const { repairedLinks, removedDangling } = await this.syncAll(opts?.skillId);
    const catalog = this.getCatalog({ forceRefresh: true });
    const catalogHashChanged = catalog.catalogHash !== prevHash;

    let reloadedScopeKeys: string[] = [];
    let markedRunningScopeKeys: string[] = [];

    if (this.onCatalogHashChanged) {
      const res = await this.onCatalogHashChanged(catalog.catalogHash, { forceReloadIdle: true });
      if (res) {
        reloadedScopeKeys = res.reloadedScopeKeys;
        markedRunningScopeKeys = res.markedRunningScopeKeys;
      }
    }

    this.broadcastCatalog(catalog);
    return {
      catalog,
      repairedLinks,
      removedDangling,
      reloadedScopeKeys,
      markedRunningScopeKeys,
      catalogHashChanged,
    };
  }

  /**
   * Checks upstream Git repos (via `git ls-remote`) or local source paths for updates.
   */
  public async checkUpdates(
    skillId?: string,
  ): Promise<{ checked: number; updates: SkillUpdateCheckItemDTO[] }> {
    const managed = this.repos.skills.listManaged();
    const targets = skillId
      ? managed.filter((m) => m.id === skillId || m.slug.toLowerCase() === skillId.toLowerCase())
      : managed.filter((m) => Boolean(m.sourceUrl));

    const updates: SkillUpdateCheckItemDTO[] = [];
    for (const rec of targets) {
      if (!rec.sourceUrl) continue;
      if (rec.originKind === "github_repo" || rec.originKind === "git_url") {
        try {
          const latest = await checkGitUpstreamCommit(
            rec.sourceUrl,
            rec.trackedRef,
            this.processRegistry,
          );
          if (latest) {
            this.repos.skills.updateManaged(rec.id, { latestUpstreamCommit: latest });
            updates.push({
              skillId: rec.id,
              slug: rec.slug,
              currentCommit: rec.installedCommit,
              latestCommit: latest,
              hasUpdate: Boolean(rec.installedCommit && latest !== rec.installedCommit),
            });
          } else {
            updates.push({
              skillId: rec.id,
              slug: rec.slug,
              currentCommit: rec.installedCommit,
              latestCommit: null,
              hasUpdate: false,
              reason: "Unable to query upstream remote.",
            });
          }
        } catch (err) {
          updates.push({
            skillId: rec.id,
            slug: rec.slug,
            currentCommit: rec.installedCommit,
            latestCommit: null,
            hasUpdate: false,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      } else if (rec.originKind === "local_dir" || rec.originKind === "skill_md") {
        const srcSkillMd =
          rec.originKind === "skill_md" ? rec.sourceUrl : join(rec.sourceUrl, "SKILL.md");
        if (existsSync(srcSkillMd)) {
          const srcSha = sha256Hex(readFileSync(srcSkillMd, "utf8"));
          const hasUpdate = srcSha !== rec.skillMdSha256;
          this.repos.skills.updateManaged(rec.id, {
            latestUpstreamCommit: hasUpdate ? srcSha : rec.installedCommit,
          });
          updates.push({
            skillId: rec.id,
            slug: rec.slug,
            currentCommit: rec.skillMdSha256.slice(0, 12),
            latestCommit: srcSha.slice(0, 12),
            hasUpdate,
          });
        }
      }
    }

    const catalog = this.getCatalog({ forceRefresh: false });
    this.broadcastCatalog(catalog);
    return { checked: updates.length, updates };
  }

  /**
   * Atomically upgrades a managed skill from its recorded sourceUrl while preserving bindings,
   * cliTargets, groupId, and tags.
   */
  public async upgradeSkill(skillId: string): Promise<{
    upgraded: SkillCatalogEntryDTO;
    previousSha256: string;
    catalog: SkillCatalogSnapshotDTO;
  }> {
    const entry = this.findEntry(skillId);
    if (!entry || !entry.managed) {
      throw new Error(`Managed skill "${skillId}" not found.`);
    }
    const rec = this.repos.skills.getManagedById(entry.id);
    if (!rec || !rec.sourceUrl) {
      throw new Error(`Skill "${entry.slug}" has no upstream source URL recorded.`);
    }

    const previousSha256 = rec.skillMdSha256;
    const sourceKind: SkillImportSourceKind =
      rec.originKind === "github_repo"
        ? "github"
        : rec.originKind === "git_url"
          ? "git_url"
          : rec.originKind === "zip_archive"
            ? "zip"
            : rec.originKind === "skill_md"
              ? "skill_md"
              : "local_path";

    const res = await this.importSkills({
      sourceKind,
      source: rec.sourceUrl,
      ref: rec.trackedRef ?? undefined,
      selectedSubpaths: rec.sourceSubpath ? [rec.sourceSubpath] : undefined,
      scope: rec.scope,
      bindings: rec.bindings,
      groupId: rec.groupId,
      tags: rec.tags,
      cliTargets: rec.cliTargets,
    });

    const upgraded =
      res.imported.find((e) => e.slug === rec.slug) ??
      res.catalog.entries.find((e) => e.id === rec.id)!;
    return { upgraded, previousSha256, catalog: res.catalog };
  }

  /**
   * Soft-deletes a managed skill: unlinks managed global junctions and moves `~/.anna/skills/<slug>`
   * to `~/.anna/skills/.trash/<slug>-<ts>/`. Refuses read-only skills with READ_ONLY_SKILL.
   */
  public async deleteSkill(skillId: string): Promise<{
    deletedId: string;
    trashPath: string;
    catalog: SkillCatalogSnapshotDTO;
  }> {
    const entry = this.findEntry(skillId);
    if (!entry) {
      throw new Error(`Skill "${skillId}" not found.`);
    }
    if (entry.readOnly || !entry.managed) {
      throw new Error(
        `READ_ONLY_SKILL: Only ANNA-managed skills can be deleted ("${entry.slug}" is ${entry.source}).`,
      );
    }

    const skillsDir = this.getSkillsDir();
    const cliDirs = this.getCliDirs();
    const prevHash = this.lastCatalogHash;

    unlinkManagedGlobalJunctions(entry.slug, skillsDir, cliDirs);

    const trashRoot = join(skillsDir, ".trash");
    mkdirSync(trashRoot, { recursive: true });
    const trashPath = join(trashRoot, `${entry.slug}-${Date.now()}`);
    if (existsSync(entry.canonicalPath)) {
      try {
        renameSync(entry.canonicalPath, trashPath);
      } catch {
        cpSync(entry.canonicalPath, trashPath, { recursive: true });
        rmSync(entry.canonicalPath, { recursive: true, force: true });
      }
    }

    this.repos.skills.deleteManaged(entry.id);
    this.fileCache.delete(entry.skillMdPath);

    const catalog = await this.finalizeMutation(prevHash);
    return { deletedId: entry.id, trashPath, catalog };
  }

  // ---- Groups & Tags CRUD ----

  public listGroups(): SkillGroupDTO[] {
    return this.repos.skills.listGroups();
  }

  public createGroup(input: {
    name: string;
    color?: string | null;
  }): { group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO } {
    const group = this.repos.skills.createGroup(input);
    const catalog = this.getCatalog({ forceRefresh: false });
    this.broadcastCatalog(catalog);
    return { group, catalog };
  }

  public updateGroup(input: {
    groupId: string;
    name?: string;
    color?: string | null;
    sortOrder?: number;
  }): { group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO } {
    const group = this.repos.skills.updateGroup(input.groupId, {
      name: input.name,
      color: input.color,
      sortOrder: input.sortOrder,
    });
    if (!group) {
      throw new Error(`Skill group "${input.groupId}" not found.`);
    }
    const catalog = this.getCatalog({ forceRefresh: false });
    this.broadcastCatalog(catalog);
    return { group, catalog };
  }

  public deleteGroup(groupId: string): { deletedId: string; catalog: SkillCatalogSnapshotDTO } {
    const ok = this.repos.skills.deleteGroup(groupId);
    if (!ok) {
      throw new Error(`Skill group "${groupId}" not found.`);
    }
    const catalog = this.getCatalog({ forceRefresh: false });
    this.broadcastCatalog(catalog);
    return { deletedId: groupId, catalog };
  }

  public async setSkillTags(
    skillId: string,
    tags: string[],
  ): Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }> {
    return this.updateSkill({ skillId, tags: normalizeSkillTags(tags) });
  }

  // ---- Doctor Diagnostics ----

  public doctor(projectId?: string): {
    summary: SkillCatalogSnapshotDTO["summary"];
    brokenJunctions: SkillCatalogEntryDTO[];
    duplicates: SkillCatalogEntryDTO[];
    legacyClaudeOnly: SkillCatalogEntryDTO[];
    conflicts: SkillCatalogEntryDTO[];
    invalidFrontmatter: SkillCatalogEntryDTO[];
  } {
    const catalog = this.getCatalog({ projectId, forceRefresh: true });
    const hasCode = (e: SkillCatalogEntryDTO, code: SkillHealthIssueDTO["code"]) =>
      e.healthIssues.some((h) => h.code === code);

    return {
      summary: catalog.summary,
      brokenJunctions: catalog.entries.filter((e) => hasCode(e, "broken_junction")),
      duplicates: catalog.entries.filter(
        (e) => hasCode(e, "duplicate_redundant") || hasCode(e, "duplicate_drift"),
      ),
      legacyClaudeOnly: catalog.entries.filter((e) => hasCode(e, "legacy_claude_only")),
      conflicts: catalog.entries.filter((e) => hasCode(e, "unmanaged_conflict")),
      invalidFrontmatter: catalog.entries.filter((e) => hasCode(e, "invalid_frontmatter")),
    };
  }

  // ---- Worktree Targeted Skill Resolution ----

  public getTargetedSkillsForWorktree(input: {
    projectId: string;
    subAgentId?: string;
    groupId?: string | null;
  }): WorktreeSkillMountItem[] {
    const skillsDir = this.getSkillsDir();
    const managed = this.repos.skills.listManaged();
    const out: WorktreeSkillMountItem[] = [];

    for (const rec of managed) {
      if (!rec.enabled || rec.scope !== "targeted") continue;
      const b = rec.bindings;
      const hitProject = b.projectIds.includes(input.projectId);
      const hitAgent = Boolean(input.subAgentId && b.subAgentIds.includes(input.subAgentId));
      const hitGroup = Boolean(input.groupId && b.groupIds.includes(input.groupId));
      if (!hitProject && !hitAgent && !hitGroup) continue;

      const canonicalDir = join(skillsDir, rec.slug);
      if (!existsSync(canonicalDir)) continue;
      out.push({
        slug: rec.slug,
        canonicalDir,
        cliTargets: rec.cliTargets,
      });
    }

    return out;
  }

  // ---- L2 Lease-Scoped fs.watch (0 Idle OS Handles) ----

  public setWatchLease(
    active: boolean,
    leaseMs = 180_000,
  ): { watching: boolean; expiresAt: number | null; activeWatcherCount: number } {
    if (!active) {
      this.releaseAllWatchers();
      return { watching: false, expiresAt: null, activeWatcherCount: 0 };
    }

    const clamped = Math.max(5_000, Math.min(3_600_000, leaseMs));
    this.leaseExpiresAt = Date.now() + clamped;

    if (this.leaseTimer) {
      clearTimeout(this.leaseTimer);
    }
    this.leaseTimer = setTimeout(() => {
      this.releaseAllWatchers();
    }, clamped);
    (this.leaseTimer as { unref?: () => void }).unref?.();

    this.ensureWatchersAttached();
    return {
      watching: this.watchers.size > 0,
      expiresAt: this.leaseExpiresAt,
      activeWatcherCount: this.watchers.size,
    };
  }

  private ensureWatchersAttached(): void {
    const skillsDir = this.getSkillsDir();
    const cliDirs = this.getCliDirs();
    const watchRoots = [
      skillsDir,
      cliDirs.agentsHub,
      cliDirs.agyOnly,
      cliDirs.codexOnly,
      cliDirs.opencodeOnly,
    ];

    for (const dir of watchRoots) {
      if (!existsSync(dir) || this.watchers.has(dir)) continue;
      try {
        const w = watch(dir, { persistent: false }, () => {
          this.scheduleWatchRefresh();
        });
        w.on("error", () => {
          // Graceful cleanup if watched directory is deleted externally
          try {
            w.close();
          } catch {
            // ignore
          }
          this.watchers.delete(dir);
        });
        this.watchers.set(dir, w);
      } catch {
        // non-fatal watch error
      }
    }
  }

  private scheduleWatchRefresh(): void {
    if (this.watchDebounceTimer) clearTimeout(this.watchDebounceTimer);
    this.watchDebounceTimer = setTimeout(() => {
      this.watchDebounceTimer = null;
      const prevHash = this.lastCatalogHash;
      const catalog = this.getCatalog({ forceRefresh: false });
      this.broadcastCatalog(catalog);
      if (catalog.catalogHash !== prevHash && this.onCatalogHashChanged) {
        void Promise.resolve(this.onCatalogHashChanged(catalog.catalogHash, { forceReloadIdle: false })).catch(
          () => {},
        );
      }
    }, 150);
    (this.watchDebounceTimer as { unref?: () => void }).unref?.();
  }

  private releaseAllWatchers(): void {
    if (this.leaseTimer) {
      clearTimeout(this.leaseTimer);
      this.leaseTimer = null;
    }
    if (this.watchDebounceTimer) {
      clearTimeout(this.watchDebounceTimer);
      this.watchDebounceTimer = null;
    }
    for (const w of this.watchers.values()) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();
    this.leaseExpiresAt = null;
  }

  public dispose(): void {
    this.releaseAllWatchers();
  }

  // ---- Internal Helpers ----

  private writeSafeReferences(targetDir: string, references: Record<string, string>): void {
    const refsDir = join(targetDir, "references");
    mkdirSync(refsDir, { recursive: true });
    for (const [rawKey, content] of Object.entries(references)) {
      const safeName = basename(rawKey.trim().replace(/\\/g, "/"));
      if (!safeName || safeName === "." || safeName === ".." || safeName.includes("..")) {
        throw new Error(`Invalid reference file name: "${rawKey}"`);
      }
      writeFileSync(join(refsDir, safeName), content, "utf8");
    }
  }

  private replaceMatchingExternalPhysicalCopiesWithTrash(slug: string, expectedSha: string): void {
    const skillsDir = this.getSkillsDir();
    const cliDirs = this.getCliDirs();
    const trashRoot = join(skillsDir, ".trash");
    mkdirSync(trashRoot, { recursive: true });

    for (const dir of [cliDirs.agentsHub, cliDirs.agyOnly, cliDirs.codexOnly, cliDirs.opencodeOnly]) {
      const slot = join(dir, slug);
      const info = inspectLinkTarget(slot);
      if (!info.exists || info.isSymlink) continue;
      const mdPath = join(slot, "SKILL.md");
      if (!existsSync(mdPath)) continue;
      try {
        const sha = sha256Hex(readFileSync(mdPath, "utf8"));
        if (sha === expectedSha) {
          renameSync(slot, join(trashRoot, `import-dedupe-${slug}-${Date.now()}`));
        }
      } catch {
        // ignore
      }
    }
  }

  private async finalizeMutation(prevHash: string): Promise<SkillCatalogSnapshotDTO> {
    const catalog = this.getCatalog({ forceRefresh: false });
    this.broadcastCatalog(catalog);
    if (catalog.catalogHash !== prevHash && this.onCatalogHashChanged) {
      await Promise.resolve(
        this.onCatalogHashChanged(catalog.catalogHash, { forceReloadIdle: false }),
      ).catch(() => {});
    }
    return catalog;
  }

  private broadcastCatalog(catalog: SkillCatalogSnapshotDTO): void {
    if (!this.journal) return;
    this.journal.emitTransient({
      type: "skills.catalogUpdated",
      payload: catalog,
    });
  }
}
