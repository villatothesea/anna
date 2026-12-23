import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type {
  ChannelWatermarkStatusDTO,
  ProjectReleaseSyncSummaryDTO,
  ProjectSummaryDTO,
  ReleaseArtifactCheckDTO,
  ReleaseChannelSource,
  ReleaseDTO,
  ReleasePreviewDTO,
  ReleaseProfileDTO,
  ReleaseProfileMode,
  ReleaseRecordParamsDTO,
  ReleaseRemoteArtifactDTO,
  ReleaseSniffResultDTO,
  ReleaseUntrackedCommitDTO,
  ReleaseVersionPolicyDTO,
  TaskCardChannelReleaseEntryDTO,
  TaskCardDTO,
} from "@anna/shared";
import {
  AnnaRpcError,
  canonicalizeChannelId,
  channelMatchesIdentifier,
  classifyChannelSyncState,
  commitsMatch,
  computeCardChannelCoverage,
  DEFAULT_RELEASE_SCRIPT_TIMEOUT_MS,
  doesAnyFileAffectChannel,
  inferCardAffectedChannels,
  isDocsOrTestsOnlyChangedFiles,
  isFormalSettlingChannel,
  isPreviewReleaseProfile,
  isStrictPathsChannel,
  isValidNonTrivialSha256,
  JSON_RPC_ERRORS,
  MAX_RELEASE_SCRIPT_TIMEOUT_MS,
  MIN_RELEASE_SCRIPT_TIMEOUT_MS,
  normalizeChannelId,
  releaseAutoArchiveMs,
  resolveChannelVersionPlan,
  resolveEffectiveVersionPolicy,
  sanitizeReleaseProfiles,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { ProjectRecord } from "../db/repos/project.repo.ts";
import type {
  ProjectReleaseChannelRecord,
  ReleaseChannelRepo,
} from "../db/repos/release-channel.repo.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import {
  GitHeadTopologyCache,
  sharedGitTopologyCache,
} from "./git-topology-cache.ts";
import {
  buildDefaultPortablePackageCommand,
  detectProjectReleaseProfiles,
  ensureProjectReleasesManifest,
  extractVersionFromSource,
  hasProjectReleasesManifest,
  loadDeclaredReleaseChannels,
  loadDeclaredReleaseProfiles,
  matchWithBunGlob,
  readRawVersionFromSource,
  resolveArtifactSpec,
  restoreVersionSourceContent,
  sha256FileStreaming,
  sniffProjectReleaseChannels,
  type VersionSourceWriteResult,
  writeProjectReleasesManifestV2,
  writeVersionToSource,
} from "./release-manifest.ts";
import { resolveProjectReleaseChannels } from "./task-card-service.ts";
import { inspectPrebuiltPortable, isSameCommit } from "./update-service.ts";
import { resolveRunningMobileApkDir, syncMobileOtaToDir } from "../server/mobile-apk.ts";
import { recordOrchV2Probe } from "../diagnostics/orch-v2-probe.ts";

export {
  buildDefaultPortablePackageCommand,
  detectProjectReleaseProfiles,
  ensureProjectReleasesManifest,
  extractVersionFromSource,
  hasProjectReleasesManifest,
  loadDeclaredReleaseChannels,
  loadDeclaredReleaseProfiles,
  matchWithBunGlob,
  readRawVersionFromSource,
  restoreVersionSourceContent,
  sha256FileStreaming,
  sniffProjectReleaseChannels,
  writeProjectReleasesManifestV2,
  writeVersionToSource,
};

function findMatchingWatermark(
  watermarks: readonly ProjectReleaseChannelRecord[],
  profile: Pick<ReleaseProfileDTO, "id" | "aliases">,
): ProjectReleaseChannelRecord | null {
  const idLower = normalizeChannelId(profile.id);
  for (const wm of watermarks) {
    if (normalizeChannelId(wm.channelId) === idLower) return wm;
  }
  if (Array.isArray(profile.aliases)) {
    for (const alias of profile.aliases) {
      const aLower = normalizeChannelId(alias);
      for (const wm of watermarks) {
        if (normalizeChannelId(wm.channelId) === aLower) return wm;
      }
    }
  }
  return null;
}

/**
 * Merges `.anna/releases.json` declared channels, DB project settings `releaseProfiles`,
 * and runtime `project_release_channels` watermarks/organic channels.
 *
 * Precedence guarantees (Release V2.5 §1.1 #2 & §2.1):
 * - Declarative config (`packageCmd`, `paths`, `excludePaths`, `versionSource`, `artifactPaths`, `aliases`)
 *   in `.anna/releases.json` ALWAYS wins over stale DB snapshots (edits take effect immediately).
 * - Explicit Settings overrides (`project.update`) can still override `name` / `releasePrompt` / `timeoutMs`.
 * - Runtime watermarks (`lastReleaseCommit`, `version`) come from `project_release_channels` first,
 *   falling back to legacy `projects.release_profiles_json` watermarks for smooth upgrades.
 * - Organic channels grown via `record` / `confirm` in `project_release_channels` are included automatically.
 */
export function resolveMergedProjectReleaseProfiles(
  project: Pick<ProjectRecord, "id" | "rootPath" | "releaseProfiles"> | Pick<ProjectRecord, "rootPath" | "releaseProfiles">,
  channelRepo?: ReleaseChannelRepo | null,
): ReleaseProfileDTO[] {
  const declared = loadDeclaredReleaseChannels(project.rootPath);
  const configured = project.releaseProfiles ?? [];
  const projectId = "id" in project ? project.id : "";
  const dbChannels = projectId && channelRepo ? channelRepo.listByProject(projectId) : [];

  const configuredById = new Map<string, ReleaseProfileDTO>();
  for (const p of configured) {
    configuredById.set(normalizeChannelId(p.id), p);
  }

  const matchedConfiguredKeys = new Set<string>();
  const matchedWatermarkIds = new Set<string>();
  const merged: ReleaseProfileDTO[] = [];
  const seen = new Set<string>();

  for (const dec of declared) {
    const key = normalizeChannelId(dec.id);
    if (seen.has(key)) continue;
    seen.add(key);

    let override = configuredById.get(key);
    if (!override && Array.isArray(dec.aliases)) {
      for (const alias of dec.aliases) {
        const hit = configuredById.get(normalizeChannelId(alias));
        if (hit) {
          override = hit;
          break;
        }
      }
    }
    if (override) {
      matchedConfiguredKeys.add(normalizeChannelId(override.id));
    }

    const wm = findMatchingWatermark(dbChannels, dec);
    if (wm) {
      matchedWatermarkIds.add(normalizeChannelId(wm.channelId));
    }

    const mergedKind = dec.kind ?? override?.kind;
    const mergedStrictPaths =
      dec.strictPaths !== undefined ? dec.strictPaths : override?.strictPaths;
    const mergedSettles =
      dec.settlesCards !== undefined
        ? dec.settlesCards
        : override?.settlesCards !== undefined
          ? override.settlesCards
          : mergedKind === "preview"
            ? false
            : true;
    const mergedVersionPolicy = dec.versionPolicy ?? override?.versionPolicy;
    const mergedPostPublishSteps =
      dec.postPublishSteps && dec.postPublishSteps.length > 0
        ? dec.postPublishSteps
        : override?.postPublishSteps && override.postPublishSteps.length > 0
          ? override.postPublishSteps
          : undefined;

    merged.push({
      ...dec,
      name: override?.name?.trim() ? override.name : dec.name,
      ...(dec.description ?? override?.description
        ? { description: dec.description ?? override?.description ?? null }
        : {}),
      mode: dec.mode ?? override?.mode ?? "script",
      ...(mergedKind ? { kind: mergedKind } : {}),
      ...(mergedStrictPaths !== undefined ? { strictPaths: mergedStrictPaths } : {}),
      settlesCards: mergedSettles,
      // `.anna/releases.json` ALWAYS takes priority for declarative build/path/artifact/policy config
      ...(mergedVersionPolicy ? { versionPolicy: mergedVersionPolicy } : {}),
      ...(mergedPostPublishSteps ? { postPublishSteps: mergedPostPublishSteps } : {}),
      packageCmd: dec.packageCmd ?? override?.packageCmd ?? null,
      releasePrompt: override?.releasePrompt ?? dec.releasePrompt ?? null,
      ...(override?.timeoutMs !== undefined
        ? { timeoutMs: override.timeoutMs }
        : dec.timeoutMs !== undefined
          ? { timeoutMs: dec.timeoutMs }
          : {}),
      lastReleaseCommit:
        wm?.lastReleaseCommit ?? override?.lastReleaseCommit ?? dec.lastReleaseCommit ?? null,
      ...(wm?.version ?? dec.version ? { version: wm?.version ?? dec.version ?? null } : {}),
      source: "declared",
    });
  }

  for (const cfg of configured) {
    const key = normalizeChannelId(cfg.id);
    if (seen.has(key) || matchedConfiguredKeys.has(key)) continue;
    seen.add(key);
    const wm = findMatchingWatermark(dbChannels, cfg);
    if (wm) matchedWatermarkIds.add(normalizeChannelId(wm.channelId));
    merged.push({
      ...cfg,
      lastReleaseCommit: wm?.lastReleaseCommit ?? cfg.lastReleaseCommit ?? null,
      ...(wm?.version ?? cfg.version ? { version: wm?.version ?? cfg.version ?? null } : {}),
      source: cfg.source ?? "settings",
    });
  }

  for (const wm of dbChannels) {
    const key = normalizeChannelId(wm.channelId);
    if (seen.has(key) || matchedWatermarkIds.has(key)) continue;
    // Skip virtual fallback `default` from `releaseProfiles` unless it has no peers and was explicitly persisted
    if (key === "default" && wm.source === "fallback") continue;
    seen.add(key);
    merged.push({
      id: wm.channelId,
      name: wm.displayName || wm.channelId,
      mode: wm.mode,
      ...(wm.kind ? { kind: wm.kind } : {}),
      settlesCards: wm.kind === "preview" ? false : true,
      packageCmd: null,
      releasePrompt: null,
      lastReleaseCommit: wm.lastReleaseCommit,
      ...(wm.version ? { version: wm.version } : {}),
      source: wm.source,
    });
  }

  return merged;
}

/**
 * Resolves effective release profiles for a project:
 * - Merged `.anna/releases.json` + settings + organic channels always win.
 * - Legacy projects containing `scripts/package-portable.ps1` smoothly receive the default
 *   `portable` channel (hydrated with any persisted watermark in `project_release_channels`).
 * - Unconfigured plain repos return `[]` here (UI shows milestone archive / Tier-1 virtual `default`).
 */
export function resolveEffectiveProjectReleaseProfiles(
  project: Pick<ProjectRecord, "id" | "rootPath" | "releaseProfiles"> | Pick<ProjectRecord, "rootPath" | "releaseProfiles">,
  channelRepo?: ReleaseChannelRepo | null,
): ReleaseProfileDTO[] {
  const merged = resolveMergedProjectReleaseProfiles(project, channelRepo);
  if (merged.length > 0) {
    return merged;
  }
  if (project.rootPath && existsSync(join(project.rootPath, "scripts", "package-portable.ps1"))) {
    const projectId = "id" in project ? project.id : "";
    const dbChannels = projectId && channelRepo ? channelRepo.listByProject(projectId) : [];
    const wm = findMatchingWatermark(dbChannels, { id: "portable", aliases: ["desktop"] });
    return [
      {
        id: "portable",
        aliases: ["desktop"],
        name: "本地便携版",
        mode: "script",
        kind: "local",
        settlesCards: true,
        packageCmd: buildDefaultPortablePackageCommand(),
        releasePrompt: null,
        lastReleaseCommit: wm?.lastReleaseCommit ?? null,
        ...(wm?.version ? { version: wm.version } : {}),
        source: "fallback",
      },
    ];
  }
  return [];
}

function isProjectGitDevRepo(
  project: Pick<ProjectRecord, "botKind" | "rootPath"> | null | undefined,
): boolean {
  if (!project || project.botKind !== "dev") return false;
  if (!project.rootPath || !project.rootPath.trim()) return false;
  return existsSync(join(project.rootPath, ".git"));
}

/**
 * Resolves formal settling channels for card coverage & sync summary.
 * When a `dev` repo has zero declared/settings/organic channels, synthesizes the Tier-1
 * virtual `default` channel (hydrated from `project_release_channels` if previously released).
 */
export function resolveProjectFormalChannels(
  project: Pick<ProjectRecord, "id" | "rootPath" | "botKind" | "releaseProfiles">,
  channelRepo?: ReleaseChannelRepo | null,
): ReleaseProfileDTO[] {
  if (!isProjectGitDevRepo(project)) return [];
  const effective = resolveEffectiveProjectReleaseProfiles(project, channelRepo);
  const formal = effective.filter((ch) => isFormalSettlingChannel(ch));
  if (formal.length > 0) return formal;

  const defaultWm = channelRepo ? channelRepo.get(project.id, "default") : null;
  return [
    {
      id: "default",
      name: "默认版本",
      mode: defaultWm?.mode ?? "milestone",
      kind: defaultWm?.kind ?? "release",
      settlesCards: true,
      packageCmd: null,
      releasePrompt: null,
      lastReleaseCommit: defaultWm?.lastReleaseCommit ?? null,
      ...(defaultWm?.version ? { version: defaultWm.version } : {}),
      source: "fallback",
    },
  ];
}

async function runHeadlessPackageCommand(
  command: string,
  cwd: string,
  opts?: {
    timeoutMs?: number;
    guardKey?: string;
    processRegistry?: ProcessTreeRegistry;
    env?: Record<string, string | undefined>;
  },
): Promise<{ passed: boolean; exitCode: number; output: string }> {
  const rawTimeout = opts?.timeoutMs;
  const timeoutMs =
    typeof rawTimeout === "number" &&
    Number.isFinite(rawTimeout) &&
    rawTimeout >= MIN_RELEASE_SCRIPT_TIMEOUT_MS &&
    rawTimeout <= MAX_RELEASE_SCRIPT_TIMEOUT_MS
      ? Math.round(rawTimeout)
      : DEFAULT_RELEASE_SCRIPT_TIMEOUT_MS;
  const isWin = process.platform === "win32";
  const argv = isWin
    ? ["powershell.exe", "-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", command]
    : ["sh", "-c", command];
  const proc = Bun.spawn(argv, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    ...(opts?.env ? { env: opts.env } : {}),
  });
  const guardKey = opts?.guardKey;
  const processRegistry = opts?.processRegistry;
  if (guardKey && processRegistry && proc.pid) {
    processRegistry.attach(guardKey, proc.pid);
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (guardKey && processRegistry) {
      void processRegistry.kill(guardKey).catch(() => {});
    }
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text().catch(() => ""),
      new Response(proc.stderr).text().catch(() => ""),
      proc.exited,
    ]);
    const combined = `${stdout}\n${stderr}`.trim();
    return {
      passed: !timedOut && exitCode === 0,
      exitCode: timedOut ? -1 : exitCode,
      output: timedOut ? `Package command timed out after ${timeoutMs}ms\n${combined}` : combined,
    };
  } finally {
    clearTimeout(timer);
    if (guardKey && processRegistry) {
      await processRegistry.kill(guardKey).catch(() => {});
    }
  }
}

export interface ReleaseAgentLaunchContext {
  project: ProjectRecord;
  release: ReleaseDTO;
  profile: ReleaseProfileDTO;
  preview: ReleasePreviewDTO;
  /** Previous version before automatic bump (when `versionPolicy.bump !== "none"`). */
  previousVersion?: string | null;
  /** True when `ReleaseService` has already atomically updated `profile.versionSource` before launching the agent. */
  versionSourceUpdated?: boolean;
}

export type ReleaseAgentLauncher = (
  ctx: ReleaseAgentLaunchContext,
) => Promise<{ subAgentId: string }>;

/**
 * Builds the `agent`-mode release task prompt injected into `RELEASE-WORKER`,
 * automatically surfacing channel version strategy (`versionPolicy` / `versionSource`)
 * and externalized `postPublishSteps` checklists (e.g. website, changelog, CDN/SHA-256 verification).
 */
export function buildReleaseAgentPrompt(input: {
  release: ReleaseDTO;
  profile: ReleaseProfileDTO;
  preview: ReleasePreviewDTO;
  previousVersion?: string | null;
  versionSourceUpdated?: boolean;
}): string {
  const { release, profile, preview, previousVersion, versionSourceUpdated } = input;
  const isPreview = release.settlesCards === false || release.profileKind === "preview";
  const policy = resolveEffectiveVersionPolicy(profile);
  const postPublishSteps =
    profile.postPublishSteps && profile.postPublishSteps.length > 0
      ? profile.postPublishSteps
      : preview.postPublishSteps && preview.postPublishSteps.length > 0
        ? preview.postPublishSteps
        : [];
  const cardLines =
    preview.cards.length > 0
      ? preview.cards
          .map((c) => `- ${c.code}: ${c.title} (merged=${c.mergedCommit?.slice(0, 8) ?? "—"})`)
          .join("\n")
      : "- (无新增 C-xxx 卡片)";
  const untrackedLines =
    preview.untrackedCommits.length > 0
      ? preview.untrackedCommits.map((u) => `- ${u.sha.slice(0, 8)}: ${u.subject}`).join("\n")
      : "";

  let versionLine: string | null = null;
  if (release.version) {
    const prev = (previousVersion ?? "").trim();
    if (prev && prev !== release.version) {
      const updatedNote =
        versionSourceUpdated && profile.versionSource
          ? `；已原子改写 \`${profile.versionSource}\`，请勿重复升号`
          : "";
      versionLine = `目标版本：\`${release.version}\`（由 \`${prev}\` 升级，策略 \`${policy.bump}\`${updatedNote}）`;
    } else {
      versionLine = `目标版本：\`${release.version}\`（策略 \`${policy.bump}\`）`;
    }
  }

  const promptLines = [
    `# ${isPreview ? "DEV 预览打包任务" : "发版任务"} ${release.code} · 通道：${profile.name} (${profile.id})`,
    `目标提交 HEAD：\`${release.targetCommit.slice(0, 12)}\`${release.prevReleaseCommit ? `（上次本通道水位线：\`${release.prevReleaseCommit.slice(0, 12)}\`）` : ""}`,
    ...(versionLine ? [versionLine] : []),
    ...(isPreview
      ? ["", "> 本次为 **预览打包模式**（`settlesCards: false`）：仅构建预览产物供验证，不核销待发版轮次卡。"]
      : []),
    "",
    "## 本次待发版变更",
    cardLines,
    ...(untrackedLines ? ["", "### 直接提交（无卡）", untrackedLines] : []),
    ...(profile.packageCmd ? ["", "## 配置打包命令", "```", profile.packageCmd, "```"] : []),
    ...(profile.releasePrompt ? ["", "## 项目发版说明", profile.releasePrompt] : []),
    ...(postPublishSteps.length > 0
      ? [
          "",
          "## 对外发布后置清单 (postPublishSteps)",
          ...postPublishSteps.map((step, i) => `${i + 1}. ${step}`),
        ]
      : []),
    "",
    "## 执行要求",
    "- 严禁擅自修改业务源码，所有测试与打包必须后台静默/无头执行（严禁弹出 GUI 窗口）。",
    ...(postPublishSteps.length > 0
      ? ["- 打包完成后必须逐项执行并核验上述「对外发布后置清单 (postPublishSteps)」，并在最终发版摘要中汇报每项核验结论。"]
      : []),
    "- 可在关键阶段调用 `anna_post_update` 回报一句话进度（将实时显示在待发版区的 R-xxx 发版中卡片上）。",
    "- 完成后输出精炼的发版摘要与产物核验结论；若打包或校验失败，请明确报错并以失败退出。",
  ];
  return promptLines.join("\n");
}

/**
 * Release V2.5 Reconciliation, Per-Channel Watermarks, Three-Tier Discovery & Record Verification Service.
 */
export class ReleaseService {
  private readonly sqlite: AnnaSqlite;
  private readonly repos: Repositories;
  private readonly journal: EventJournal;
  private readonly processRegistry?: ProcessTreeRegistry;
  private readonly topology: GitHeadTopologyCache;
  private readonly annaHome?: string;
  private readonly onReleaseCompleted?: (release: ReleaseDTO) => void;
  private readonly onProjectUpdated?: (project: ProjectRecord) => ProjectSummaryDTO | null;
  private readonly probeEnabled?: boolean;
  private getMobileApkTargetDir?: () => string | null;
  private releaseAgentLauncher?: ReleaseAgentLauncher;
  private readonly inFlightProjectIds = new Set<string>();
  private readonly inFlightAgentReleaseByProject = new Map<string, string>();
  private readonly inFlightScriptReleaseByProject = new Map<string, string>();
  private readonly backgroundScriptJobs = new Map<string, Promise<ReleaseDTO | null>>();
  private readonly localArtifactScanCache = new Map<string, string>();
  private readonly reconcilingArtifactsProjectIds = new Set<string>();
  private readonly activeBatchByProject = new Map<
    string,
    {
      projectId: string;
      headCommit: string;
      snapshotCardIds: string[];
      configuredChannels: string[];
      effectiveProfiles: ReleaseProfileDTO[];
      steps: Array<{
        releaseId: string;
        profile: ReleaseProfileDTO;
        effectiveChannels: string[];
        resolvedMode: ReleaseProfileMode;
        customPackageCmd: string;
      }>;
      currentIndex: number;
      archivedCardIds: Set<string>;
      explicitVersion?: string;
      summaryMd?: string;
      packageCmd?: string;
      artifactPaths?: string[];
      skipPrebuiltCheck?: boolean;
    }
  >();

  constructor(deps: {
    sqlite: AnnaSqlite;
    repos: Repositories;
    journal: EventJournal;
    processRegistry?: ProcessTreeRegistry;
    topologyCache?: GitHeadTopologyCache;
    annaHome?: string;
    onReleaseCompleted?: (release: ReleaseDTO) => void;
    onProjectUpdated?: (project: ProjectRecord) => ProjectSummaryDTO | null;
    releaseAgentLauncher?: ReleaseAgentLauncher;
    probeEnabled?: boolean;
  }) {
    this.sqlite = deps.sqlite;
    this.repos = deps.repos;
    this.journal = deps.journal;
    this.processRegistry = deps.processRegistry;
    this.topology = deps.topologyCache ?? sharedGitTopologyCache;
    this.annaHome = deps.annaHome;
    this.onReleaseCompleted = deps.onReleaseCompleted;
    this.onProjectUpdated = deps.onProjectUpdated;
    this.releaseAgentLauncher = deps.releaseAgentLauncher;
    this.probeEnabled = deps.probeEnabled;
  }

  public setReleaseAgentLauncher(launcher: ReleaseAgentLauncher): void {
    this.releaseAgentLauncher = launcher;
  }

  public setMobileApkTargetDirProvider(provider: () => string | null): void {
    this.getMobileApkTargetDir = provider;
  }

  private syncMobileOtaArtifactsToRuntimeDir(input: {
    project: ProjectRecord;
    channelId: string;
    effectiveChannels: string[];
    artifacts: ReleaseArtifactCheckDTO[];
  }): void {
    const isMobileOtaRelease =
      input.channelId.toLowerCase().includes("ota") ||
      input.effectiveChannels.some((c) => c.toLowerCase().includes("ota")) ||
      input.artifacts.some((a) => a.path.replace(/\\/g, "/").toLowerCase().endsWith("/dist/mobile/web-bundle.zip"));
    if (!isMobileOtaRelease) return;
    const targetDir =
      this.getMobileApkTargetDir?.() ??
      resolveRunningMobileApkDir({
        runtimeDir: import.meta.dir,
        envApkDir: process.env.ANNA_MOBILE_APK_DIR ?? null,
      });
    if (!targetDir) return;
    try {
      const res = syncMobileOtaToDir({
        sourceDirs: [join(input.project.rootPath, "dist", "mobile")],
        targetDir,
      });
      if (res.synced) {
        console.info(
          `[annad] [release][mobile-ota] synced bundle (${res.sourceBuiltAt ?? "unknown"}) from ${res.sourceDir} -> ${res.targetDir}`,
        );
      }
    } catch (err) {
      console.warn(
        `[annad] [release][mobile-ota] sync to ${targetDir} failed:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  public listReleases(filter?: { projectId?: string; limit?: number }): ReleaseDTO[] {
    return this.repos.releases.list(filter);
  }

  public getInFlightAgentReleaseId(projectId: string): string | null {
    return this.inFlightAgentReleaseByProject.get(projectId) ?? null;
  }

  public getInFlightScriptReleaseId(projectId: string): string | null {
    return this.inFlightScriptReleaseByProject.get(projectId) ?? null;
  }

  public async waitForBackgroundScriptRelease(releaseId: string): Promise<ReleaseDTO | null> {
    const job = this.backgroundScriptJobs.get(releaseId);
    if (job) {
      return await job;
    }
    return this.repos.releases.getById(releaseId);
  }

  public async waitForAllBackgroundScriptReleases(): Promise<void> {
    const jobs = Array.from(this.backgroundScriptJobs.values());
    if (jobs.length > 0) {
      await Promise.allSettled(jobs);
    }
  }

  private broadcastProjectUpdated(project: ProjectRecord): ProjectSummaryDTO | null {
    const fresh = this.repos.projects.getById(project.id) ?? project;
    const summary = this.onProjectUpdated?.(fresh) ?? null;
    if (summary) {
      this.journal.append({
        type: "project.updated",
        projectId: fresh.id,
        payload: { project: summary },
      });
    }
    return summary;
  }

  /**
   * Read-only 6-category repository sniffer (Tier 2 discovery, ~0.08ms, zero disk writes).
   */
  public sniffReleaseChannels(projectId: string): ReleaseSniffResultDTO {
    const project = this.getProjectOrThrow(projectId);
    const hasManifest = hasProjectReleasesManifest(project.rootPath);
    const manifestPath = project.rootPath ? join(project.rootPath, ".anna", "releases.json") : "";
    const channels = hasManifest
      ? loadDeclaredReleaseChannels(project.rootPath)
      : sniffProjectReleaseChannels(project.rootPath);
    const recommended =
      !hasManifest &&
      (channels.length >= 2 ||
        (channels.length === 1 &&
          channels[0]!.mode === "script" &&
          (project.releaseProfiles?.length ?? 0) === 0));
    return {
      projectId: project.id,
      hasManifest,
      manifestPath,
      channels,
      recommended,
      ...(hasManifest
        ? { reason: "Project already has .anna/releases.json" }
        : channels.length === 0
          ? { reason: "No multi-channel or build packager conventions detected; using Tier-1 default channel" }
          : {}),
    };
  }

  /**
   * Confirms & writes sniffed channels to `.anna/releases.json` (V2 schema), initializes
   * `project_release_channels` baseline watermarks (inheriting aliases / `default` / latest Git tag),
   * retires virtual `default`, and reconciles active pending cards so historical commits never flood.
   */
  public applySniffedChannels(input: {
    projectId: string;
    channels?: ReleaseProfileDTO[];
    overwrite?: boolean;
  }): {
    created: boolean;
    existed: boolean;
    manifestPath: string;
    channels: ReleaseProfileDTO[];
    seededWatermarks: number;
    project: ProjectSummaryDTO | null;
  } {
    const project = this.getProjectOrThrow(input.projectId);
    const candidateChannels =
      input.channels && input.channels.length > 0
        ? sanitizeReleaseProfiles(input.channels)
        : sniffProjectReleaseChannels(project.rootPath);
    if (candidateChannels.length === 0) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `No release channels detected or provided for project ${project.name}`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const writeRes = writeProjectReleasesManifestV2(project.rootPath, candidateChannels, {
      overwrite: input.overwrite,
    });
    const activeChannels =
      writeRes.channels.length > 0 ? writeRes.channels : candidateChannels;

    const existingWms = this.repos.releaseChannels.listByProject(project.id, { includeRetired: true });
    const defaultWm = existingWms.find((w) => normalizeChannelId(w.channelId) === "default") ?? null;
    const latestTag = this.topology.resolveLatestGitTag(project.rootPath);
    let seededWatermarks = 0;

    this.sqlite.transaction(() => {
      for (const ch of activeChannels) {
        if (!isFormalSettlingChannel(ch)) continue;
        const directOrAlias = findMatchingWatermark(existingWms, ch);
        let commit = directOrAlias?.lastReleaseCommit ?? null;
        let version = directOrAlias?.version ?? null;
        let lastReleaseId = directOrAlias?.lastReleaseId ?? null;
        let lastReleaseCode = directOrAlias?.lastReleaseCode ?? null;
        let lastReleasedAt = directOrAlias?.lastReleasedAt ?? null;

        // Priority 1: inherit from matching alias or released history or fallback `default`
        if (!commit) {
          const histCandidates = [ch.id, ...(ch.aliases ?? [])];
          for (const cid of histCandidates) {
            const rel = this.repos.releases.getLatestReleased(project.id, cid);
            if (rel?.targetCommit) {
              commit = rel.targetCommit;
              version = version ?? rel.version ?? null;
              lastReleaseId = rel.id;
              lastReleaseCode = rel.code;
              lastReleasedAt = rel.releasedAt ?? rel.updatedAt;
              break;
            }
          }
        }
        if (!commit && defaultWm?.lastReleaseCommit) {
          commit = defaultWm.lastReleaseCommit;
          version = version ?? defaultWm.version;
          lastReleaseId = defaultWm.lastReleaseId;
          lastReleaseCode = defaultWm.lastReleaseCode;
          lastReleasedAt = defaultWm.lastReleasedAt;
        }
        // Priority 2: latest reachable Git Tag (`v1.4.0` -> version `1.4.0`, commit SHA)
        if (!commit && latestTag) {
          commit = latestTag.commit;
          version = version ?? latestTag.version;
        }

        if (commit) seededWatermarks += 1;
        this.repos.releaseChannels.upsert({
          projectId: project.id,
          channelId: ch.id,
          displayName: ch.name,
          mode: ch.mode,
          kind: ch.kind ?? null,
          source: "declared",
          version,
          lastReleaseId,
          lastReleaseCode,
          lastReleaseCommit: commit,
          lastReleasedAt,
          retiredAt: null,
        });

        // Retire any legacy alias row (e.g. `portable` -> `desktop`) so it doesn't show twice
        if (directOrAlias && normalizeChannelId(directOrAlias.channelId) !== normalizeChannelId(ch.id)) {
          this.repos.releaseChannels.retire(project.id, directOrAlias.channelId);
        }
      }

      // Retire virtual `default` once real channels are declared
      if (defaultWm && activeChannels.some((c) => normalizeChannelId(c.id) !== "default")) {
        this.repos.releaseChannels.retire(project.id, "default");
      }
    });

    this.reconcilePendingCardsForProject(project);
    const summary = this.broadcastProjectUpdated(project);
    return {
      created: writeRes.created,
      existed: writeRes.existed,
      manifestPath: writeRes.manifestPath,
      channels: resolveMergedProjectReleaseProfiles(project, this.repos.releaseChannels),
      seededWatermarks,
      project: summary,
    };
  }

  /**
   * Scans the project's root directory for common build/release scripts and writes
   * `<rootPath>/.anna/releases.json` if missing (NEVER overwrites an existing manifest),
   * then broadcasts `project.updated` so clients immediately refresh channel pickers.
   */
  public detectAndGenerateReleaseProfiles(projectId: string): {
    created: boolean;
    existed: boolean;
    manifestPath: string;
    profiles: ReleaseProfileDTO[];
    project: ProjectSummaryDTO | null;
  } {
    const project = this.getProjectOrThrow(projectId);
    const result = ensureProjectReleasesManifest(project.rootPath);
    const mergedProfiles = resolveMergedProjectReleaseProfiles(project, this.repos.releaseChannels);
    const summary = this.broadcastProjectUpdated(project);
    return {
      created: result.created,
      existed: result.existed,
      manifestPath: result.manifestPath,
      profiles: mergedProfiles,
      project: summary,
    };
  }

  /**
   * Idempotent boot-time migration (§5.3, <5ms):
   * 1. Backfills `project_release_channels` from historical `releases (status='released')` &
   *    `projects.release_profiles_json` (preserving alias mappings such as `portable` -> `desktop`).
   * 2. Reconciles active `merged_unreleased` cards' `affectedChannels` & ancestor-already-covered
   *    channels so upgrading never resurrects old cards as false pending alerts.
   */
  public backfillChannelWatermarksOnBoot(): { seededChannels: number; reconciledCards: number } {
    const projects = this.repos.projects.list(false);
    let seededChannels = 0;
    let reconciledCards = 0;

    for (const project of projects) {
      if (!isProjectGitDevRepo(project)) continue;
      const declared = loadDeclaredReleaseChannels(project.rootPath);
      const releasedRows = this.repos.releases
        .list({ projectId: project.id, status: "released", limit: 200 })
        .slice()
        .sort((a, b) => (a.seq - b.seq) || (a.createdAt - b.createdAt));

      const mapToCanonical = (rawId: string): { id: string; declaredMatch: ReleaseProfileDTO | null } => {
        const clean = normalizeChannelId(rawId);
        for (const dec of declared) {
          if (channelMatchesIdentifier(dec, clean)) {
            return { id: normalizeChannelId(dec.id), declaredMatch: dec };
          }
        }
        return { id: clean, declaredMatch: null };
      };

      // Seed from historical released R-xxx (oldest -> newest so newest wins)
      for (const rel of releasedRows) {
        if (rel.settlesCards === false || rel.profileKind === "preview") continue;
        const rawChan = (rel.profileId ?? rel.channels[0] ?? "default").trim();
        if (!rawChan || rawChan.toLowerCase() === "milestone") {
          // Track milestone releases under `default` if no named channel exists
          const targetId = declared.length === 0 && project.releaseProfiles.length === 0 ? "default" : rawChan.toLowerCase();
          if (!targetId) continue;
          const existing = this.repos.releaseChannels.get(project.id, targetId);
          if (!existing || !existing.lastReleaseCommit) {
            this.repos.releaseChannels.upsert({
              projectId: project.id,
              channelId: targetId,
              displayName: targetId === "default" ? "默认版本" : (rel.profileName || targetId),
              mode: rel.profileMode ?? "milestone",
              kind: rel.profileKind ?? null,
              source: targetId === "default" ? "fallback" : "settings",
              version: rel.version ?? null,
              lastReleaseId: rel.id,
              lastReleaseCode: rel.code,
              lastReleaseCommit: rel.targetCommit,
              lastReleasedAt: rel.releasedAt ?? rel.updatedAt,
              artifacts: rel.artifacts,
            });
            seededChannels += 1;
          }
          continue;
        }
        const { id: canonId, declaredMatch } = mapToCanonical(rawChan);
        const existing = this.repos.releaseChannels.get(project.id, canonId);
        const shouldWrite =
          !existing ||
          !existing.lastReleaseCommit ||
          (existing.lastReleasedAt ?? 0) <= (rel.releasedAt ?? rel.updatedAt ?? 0);
        if (shouldWrite) {
          this.repos.releaseChannels.upsert({
            projectId: project.id,
            channelId: canonId,
            displayName: declaredMatch?.name ?? rel.profileName ?? canonId,
            mode: declaredMatch?.mode ?? rel.profileMode ?? "script",
            kind: declaredMatch?.kind ?? rel.profileKind ?? null,
            source: declaredMatch ? "declared" : "settings",
            version: rel.version ?? existing?.version ?? null,
            lastReleaseId: rel.id,
            lastReleaseCode: rel.code,
            lastReleaseCommit: rel.targetCommit,
            lastReleasedAt: rel.releasedAt ?? rel.updatedAt,
            artifacts: rel.artifacts,
          });
          seededChannels += 1;
        }
      }

      // Seed from legacy `projects.release_profiles_json` watermarks if table still lacks them
      for (const prof of project.releaseProfiles) {
        if (!prof.lastReleaseCommit || !isFormalSettlingChannel(prof)) continue;
        const { id: canonId, declaredMatch } = mapToCanonical(prof.id);
        const existing = this.repos.releaseChannels.get(project.id, canonId);
        if (!existing || !existing.lastReleaseCommit) {
          this.repos.releaseChannels.upsert({
            projectId: project.id,
            channelId: canonId,
            displayName: declaredMatch?.name ?? prof.name,
            mode: declaredMatch?.mode ?? prof.mode,
            kind: declaredMatch?.kind ?? prof.kind ?? null,
            source: declaredMatch ? "declared" : "settings",
            version: prof.version ?? existing?.version ?? null,
            lastReleaseCommit: prof.lastReleaseCommit,
            lastReleasedAt: existing?.lastReleasedAt ?? project.updatedAt,
          });
          seededChannels += 1;
        }
      }

      this.reconcileLocalArtifactWatermarksForProject(project);
      reconciledCards += this.reconcilePendingCardsForProject(project);
    }

    return { seededChannels, reconciledCards };
  }

  private static readonly MAX_LOCAL_ARTIFACT_CACHE = 256;
  private static readonly COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

  private buildLocalArtifactFingerprint(
    rootPath: string,
    ch: ReleaseProfileDTO,
    headCommit: string,
    currentWatermark: string | null,
  ): { fingerprint: string; candidatePaths: string[]; isPortableChannel: boolean } {
    const chId = normalizeChannelId(ch.id);
    const hasPortableAlias =
      chId === "desktop" ||
      chId === "portable" ||
      (Array.isArray(ch.aliases) && ch.aliases.some((a) => normalizeChannelId(a) === "portable")) ||
      (Array.isArray(ch.artifactPaths) &&
        ch.artifactPaths.some((p) => p.replace(/\\/g, "/").toLowerCase().includes("portable-ready")));

    const paths: string[] = [];
    if (hasPortableAlias) {
      paths.push(join(rootPath, "dist", "portable-ready", "nsh", "build-meta.json"));
      paths.push(join(rootPath, "dist", "portable-ready", "ANNA.exe"));
    }
    if (Array.isArray(ch.artifactPaths)) {
      for (const spec of ch.artifactPaths) {
        if (!spec || /[*?{\[]/.test(spec)) continue;
        const resolved = resolveArtifactSpec(rootPath, spec, this.annaHome);
        if (resolved.resolvedPath && !paths.includes(resolved.resolvedPath)) {
          paths.push(resolved.resolvedPath);
        } else if (!resolved.resolvedPath && resolved.expandedSpec && !paths.includes(resolved.expandedSpec)) {
          paths.push(resolved.expandedSpec);
        }
      }
    }

    const mtimes: string[] = [];
    for (const p of paths) {
      try {
        const st = statSync(p);
        mtimes.push(`${p}:${st.mtimeMs}:${st.size}`);
      } catch {
        mtimes.push(`${p}:missing`);
      }
    }
    const fingerprint = `${headCommit}|${currentWatermark ?? ""}|${mtimes.join("|")}`;
    return { fingerprint, candidatePaths: paths, isPortableChannel: hasPortableAlias };
  }

  private inspectLocalChannelArtifactCommit(
    rootPath: string,
    ch: ReleaseProfileDTO,
    isPortableChannel: boolean,
  ): { commit: string; version: string | null; builtAtMs: number | null } | null {
    // 1. Portable-ready (`dist/portable-ready/nsh/build-meta.json`) — verifies all 6 core files exist
    if (isPortableChannel) {
      const portableDir = join(rootPath, "dist", "portable-ready");
      const inspection = inspectPrebuiltPortable(portableDir);
      if (inspection.ready && inspection.prebuiltCommit && ReleaseService.COMMIT_SHA_RE.test(inspection.prebuiltCommit)) {
        const builtAtParsed = inspection.prebuiltAt ? Date.parse(inspection.prebuiltAt) : Number.NaN;
        const version =
          extractVersionFromSource(rootPath, ch.versionSource, this.annaHome) ??
          extractVersionFromSource(rootPath, "apps/desktop/nsh.json#version", this.annaHome) ??
          null;
        return {
          commit: inspection.prebuiltCommit,
          version,
          builtAtMs: Number.isFinite(builtAtParsed) ? builtAtParsed : null,
        };
      }
    }

    // 2. Generic channels declaring `artifactPaths` with JSON metadata carrying a Git commit SHA
    if (!Array.isArray(ch.artifactPaths) || ch.artifactPaths.length === 0) {
      return null;
    }

    const resolvedFiles: string[] = [];
    for (const spec of ch.artifactPaths) {
      const resolved = resolveArtifactSpec(rootPath, spec, this.annaHome);
      if (!resolved.resolvedPath) return null;
      if (!resolved.isDirectory) {
        try {
          const st = statSync(resolved.resolvedPath);
          if (!st.isFile() || st.size <= 0) return null;
        } catch {
          return null;
        }
      }
      resolvedFiles.push(resolved.resolvedPath);
    }

    const chId = normalizeChannelId(ch.id);
    const commitKeys = chId.includes("ota")
      ? ["webBundleCommit", "otaCommit", "buildCommit", "commit", "gitCommit", "headCommit", "sha"]
      : chId.includes("apk")
        ? ["apkCommit", "nativeCommit", "buildCommit", "commit", "gitCommit", "headCommit", "sha"]
        : ["buildCommit", "commit", "gitCommit", "headCommit", "sha"];
    const builtAtKeys = chId.includes("ota")
      ? ["webBundleBuiltAt", "builtAt", "timestamp"]
      : chId.includes("apk")
        ? ["apkBuiltAt", "builtAt", "timestamp"]
        : ["builtAt", "timestamp"];

    for (const filePath of resolvedFiles) {
      if (!filePath.toLowerCase().endsWith(".json")) continue;
      try {
        const raw = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        let detectedCommit: string | null = null;
        for (const key of commitKeys) {
          const val = raw[key];
          if (typeof val === "string" && ReleaseService.COMMIT_SHA_RE.test(val.trim())) {
            detectedCommit = val.trim();
            break;
          }
        }
        if (!detectedCommit) continue;

        let builtAtMs: number | null = null;
        for (const key of builtAtKeys) {
          const val = raw[key];
          if (typeof val === "number" && Number.isFinite(val) && val > 0) {
            builtAtMs = val;
            break;
          }
          if (typeof val === "string" && val.trim()) {
            const parsed = Date.parse(val.trim());
            if (Number.isFinite(parsed)) {
              builtAtMs = parsed;
              break;
            }
          }
        }

        const version =
          extractVersionFromSource(rootPath, ch.versionSource, this.annaHome) ??
          (chId.includes("ota") && typeof raw.webBundleVersion === "string" && raw.webBundleVersion.trim()
            ? raw.webBundleVersion.trim()
            : typeof raw.version === "string" && raw.version.trim()
              ? raw.version.trim()
              : null);

        return { commit: detectedCommit, version, builtAtMs };
      } catch {
        // ignore malformed JSON
      }
    }

    return null;
  }

  /**
   * Automatically reconciles per-channel watermarks from verified local build artifacts
   * (e.g. `dist/portable-ready/nsh/build-meta.json` or configured `artifactPaths` JSON manifests)
   * when the local artifact's commit is reachable on the integration branch AND strictly newer
   * than the ledger watermark. Uses an mtime fingerprint cache so unchanged files cost ~0.01ms.
   */
  public reconcileLocalArtifactWatermarksForProject(
    project: ProjectRecord,
  ): { advancedChannels: string[]; reconciledCards: number } {
    if (!isProjectGitDevRepo(project)) {
      return { advancedChannels: [], reconciledCards: 0 };
    }
    if (
      this.inFlightProjectIds.has(project.id) ||
      this.reconcilingArtifactsProjectIds.has(project.id)
    ) {
      return { advancedChannels: [], reconciledCards: 0 };
    }

    const headCommit = this.topology.getHeadCommit(project.rootPath);
    if (!headCommit) return { advancedChannels: [], reconciledCards: 0 };

    this.reconcilingArtifactsProjectIds.add(project.id);
    try {
      const formalChannels = resolveProjectFormalChannels(project, this.repos.releaseChannels);
      if (formalChannels.length === 0) return { advancedChannels: [], reconciledCards: 0 };

      const wmRows = this.repos.releaseChannels.listByProject(project.id);
      const packagingReleases = this.repos.releases.list({
        projectId: project.id,
        status: "packaging",
        limit: 20,
      });

      const advancedChannels: string[] = [];

      for (const ch of formalChannels) {
        if (!isFormalSettlingChannel(ch)) continue;
        const isPackaging = packagingReleases.some(
          (rel) =>
            (rel.profileId && channelMatchesIdentifier(ch, rel.profileId)) ||
            (formalChannels.length === 1 && !rel.profileId),
        );
        if (isPackaging) continue;

        const wm = findMatchingWatermark(wmRows, ch);
        const currentWatermark = wm?.lastReleaseCommit ?? ch.lastReleaseCommit ?? null;
        const cacheKey = `${project.id}:${normalizeChannelId(ch.id)}`;
        const { fingerprint, isPortableChannel } = this.buildLocalArtifactFingerprint(
          project.rootPath,
          ch,
          headCommit,
          currentWatermark,
        );
        if (this.localArtifactScanCache.get(cacheKey) === fingerprint) {
          continue;
        }

        const recordCache = (fp: string) => {
          if (this.localArtifactScanCache.size >= ReleaseService.MAX_LOCAL_ARTIFACT_CACHE) {
            const oldest = this.localArtifactScanCache.keys().next().value;
            if (oldest !== undefined) this.localArtifactScanCache.delete(oldest);
          }
          this.localArtifactScanCache.set(cacheKey, fp);
        };

        const detected = this.inspectLocalChannelArtifactCommit(
          project.rootPath,
          ch,
          isPortableChannel,
        );
        if (!detected) {
          recordCache(fingerprint);
          continue;
        }

        const fullSha = this.topology.resolveReachableCommitOnHead(
          project.rootPath,
          detected.commit,
          project.integrationBranch,
        );
        if (!fullSha) {
          recordCache(fingerprint);
          continue;
        }

        if (currentWatermark && commitsMatch(currentWatermark, fullSha)) {
          recordCache(fingerprint);
          continue;
        }
        if (
          currentWatermark &&
          !this.topology.isAncestor(project.rootPath, currentWatermark, fullSha)
        ) {
          // Local artifact is older than (or diverged from) current ledger watermark: never regress
          recordCache(fingerprint);
          continue;
        }

        const now = Date.now();
        const chId = normalizeChannelId(ch.id);
        this.sqlite.transaction(() => {
          this.repos.releaseChannels.upsert({
            projectId: project.id,
            channelId: chId,
            displayName: ch.name,
            mode: ch.mode,
            kind: ch.kind ?? null,
            source: (wm?.source ?? ch.source ?? "declared") as ReleaseChannelSource,
            version: detected.version ?? wm?.version ?? ch.version ?? null,
            lastReleaseId: wm?.lastReleaseId ?? null,
            lastReleaseCode: wm?.lastReleaseCode ?? null,
            lastReleaseCommit: fullSha,
            lastReleasedAt: detected.builtAtMs ?? now,
            retiredAt: null,
          });
          if (chId !== "default" && chId !== "milestone") {
            const defaultRow = this.repos.releaseChannels.get(project.id, "default");
            if (defaultRow && defaultRow.source === "fallback" && !defaultRow.retiredAt) {
              this.repos.releaseChannels.retire(project.id, "default", now);
            }
          }
          if (project.releaseProfiles.some((p) => channelMatchesIdentifier(p, ch.id))) {
            this.repos.projects.updateReleaseProfileWatermark(project.id, ch.id, fullSha, null);
          }
        });

        advancedChannels.push(chId);
        const updatedFp = this.buildLocalArtifactFingerprint(
          project.rootPath,
          ch,
          headCommit,
          fullSha,
        ).fingerprint;
        recordCache(updatedFp);
      }

      const reconciledCards =
        advancedChannels.length > 0 ? this.reconcilePendingCardsForProject(project) : 0;
      return { advancedChannels, reconciledCards };
    } finally {
      this.reconcilingArtifactsProjectIds.delete(project.id);
    }
  }

  /**
   * Skips/ignores the current pending delta for a single release channel:
   * - Exempts all `merged_unreleased` cards requiring `channelId` (settling any card whose
   *   remaining required channels are now fully covered).
   * - Advances the channel's watermark commit to `HEAD` (without creating a fake R-xxx release)
   *   so untracked commits or never-released channels immediately clear to synced.
   */
  public skipChannelRelease(input: {
    projectId: string;
    channelId: string;
    reason?: string;
  }): {
    channelId: string;
    skippedCommit: string | null;
    exemptedCardIds: string[];
    channel: ChannelWatermarkStatusDTO | null;
    project: ProjectSummaryDTO | null;
  } {
    const project = this.getProjectOrThrow(input.projectId);
    const rawChannelId = (input.channelId ?? "").trim();
    if (!rawChannelId) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "channelId is required for release.skipChannel",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const formalChannels = resolveProjectFormalChannels(project, this.repos.releaseChannels);
    const matchedProfile =
      formalChannels.find((ch) => channelMatchesIdentifier(ch, rawChannelId)) ?? null;
    const canonChannelId = matchedProfile
      ? normalizeChannelId(matchedProfile.id)
      : canonicalizeChannelId(rawChannelId, formalChannels) || normalizeChannelId(rawChannelId);
    const headCommit = this.topology.getHeadCommit(project.rootPath);
    const now = Date.now();
    const trimmedReason = input.reason?.trim();
    const note = trimmedReason
      ? `[免发版:${canonChannelId}] ${trimmedReason}`
      : `[免发版:${canonChannelId}] 跳过此版`;

    const updatedCards: TaskCardDTO[] = [];
    const exemptedCardIds: string[] = [];

    this.sqlite.transaction(() => {
      const pending = this.repos.taskCards.listMergedUnreleased(project.id);
      for (const card of pending) {
        const preCov = computeCardChannelCoverage(card, formalChannels);
        if (!preCov.remaining.includes(canonChannelId)) continue;

        const mergedExempted = Array.from(
          new Set([
            ...(card.exemptedChannels ?? []).map((c) => canonicalizeChannelId(c, formalChannels)),
            canonChannelId,
          ]),
        ).filter(Boolean);

        const ancestorSatisfied = this.computeAncestorSatisfiedChannels(project, card, formalChannels);
        const postCov = computeCardChannelCoverage(
          {
            affectedChannels: card.affectedChannels,
            releasedChannels: card.releasedChannels,
            exemptedChannels: mergedExempted,
          },
          formalChannels,
          ancestorSatisfied,
        );

        const nextFeedback = card.feedbackMd
          ? card.feedbackMd.includes(note)
            ? card.feedbackMd
            : `${card.feedbackMd}\n\n${note}`
          : note;

        const updated = this.repos.taskCards.update(card.id, {
          exemptedChannels: mergedExempted,
          feedbackMd: nextFeedback,
          ...(postCov.allCovered
            ? {
                status: postCov.allExemptOnly ? "archived" : "released",
                ...(postCov.allExemptOnly ? {} : { releasedAt: now }),
                archivedAt: now,
              }
            : {}),
        });
        if (updated) {
          updatedCards.push(updated);
          exemptedCardIds.push(updated.id);
        }
      }

      if (headCommit) {
        const wmRows = this.repos.releaseChannels.listByProject(project.id);
        const existingWm = matchedProfile
          ? findMatchingWatermark(wmRows, matchedProfile)
          : this.repos.releaseChannels.get(project.id, canonChannelId);
        this.repos.releaseChannels.upsert({
          projectId: project.id,
          channelId: canonChannelId,
          displayName: matchedProfile?.name ?? existingWm?.displayName ?? canonChannelId,
          mode: matchedProfile?.mode ?? existingWm?.mode ?? "script",
          kind: matchedProfile?.kind ?? existingWm?.kind ?? null,
          source: (existingWm?.source ?? matchedProfile?.source ?? "declared") as ReleaseChannelSource,
          version: existingWm?.version ?? matchedProfile?.version ?? null,
          lastReleaseId: existingWm?.lastReleaseId ?? null,
          lastReleaseCode: existingWm?.lastReleaseCode ?? null,
          lastReleaseCommit: headCommit,
          lastReleasedAt: existingWm?.lastReleasedAt ?? now,
          retiredAt: null,
        });
        if (project.releaseProfiles.some((p) => channelMatchesIdentifier(p, canonChannelId))) {
          this.repos.projects.updateReleaseProfileWatermark(project.id, canonChannelId, headCommit, null);
        }
      }
    });

    for (const card of updatedCards) {
      this.journal.append({
        type: "taskCard.updated",
        projectId: project.id,
        ...(card.subAgentId ? { subAgentId: card.subAgentId } : {}),
        payload: { card },
      });
    }

    const freshProject = this.repos.projects.getById(project.id) ?? project;
    const summary = this.broadcastProjectUpdated(freshProject);
    const syncChannel =
      summary?.releaseSync?.channels.find(
        (c) => normalizeChannelId(c.id) === canonChannelId,
      ) ?? null;

    return {
      channelId: canonChannelId,
      skippedCommit: headCommit,
      exemptedCardIds,
      channel: syncChannel,
      project: summary,
    };
  }

  /**
   * Idempotently refreshes `affectedChannels` and ancestor-satisfied `releasedChannels` on active
   * `merged_unreleased` cards for a project so multi-channel watermarks stay accurate after upgrades or sniff apply.
   */
  public reconcilePendingCardsForProject(project: ProjectRecord): number {
    const pending = this.repos.taskCards.listMergedUnreleased(project.id);
    if (pending.length === 0) return 0;
    const formalChannels = resolveProjectFormalChannels(project, this.repos.releaseChannels);
    if (formalChannels.length === 0) return 0;

    let updatedCount = 0;
    const now = Date.now();
    for (const card of pending) {
      let nextAffected = card.affectedChannels;
      let autoExemptNow = false;
      if (card.changedFiles.length > 0) {
        const inferred = inferCardAffectedChannels(formalChannels, card.changedFiles, matchWithBunGlob);
        if (inferred.autoExempt) {
          nextAffected = [];
          autoExemptNow = true;
        } else if (inferred.affectedChannels.length > 0) {
          nextAffected = inferred.affectedChannels;
        }
      }
      const ancestorSatisfied = this.computeAncestorSatisfiedChannels(project, card, formalChannels);
      const nextReleased = Array.from(
        new Set([
          ...card.releasedChannels.map((c) => canonicalizeChannelId(c, formalChannels)),
          ...ancestorSatisfied,
        ]).values(),
      ).filter(Boolean);

      const affectedChanged =
        nextAffected.length !== card.affectedChannels.length ||
        nextAffected.some((v, i) => v !== card.affectedChannels[i]);
      const releasedChanged =
        nextReleased.length !== card.releasedChannels.length ||
        nextReleased.some((v, i) => v !== card.releasedChannels[i]);

      if (!autoExemptNow && !affectedChanged && !releasedChanged) continue;
      const coverage = autoExemptNow
        ? { allCovered: true, allExemptOnly: true }
        : computeCardChannelCoverage(
            {
              affectedChannels: nextAffected,
              releasedChannels: nextReleased,
              exemptedChannels: card.exemptedChannels,
            },
            formalChannels,
            ancestorSatisfied,
          );

      const updated = this.repos.taskCards.update(card.id, {
        affectedChannels: nextAffected,
        releasedChannels: nextReleased,
        ...(coverage.allCovered
          ? {
              status: coverage.allExemptOnly ? "archived" : "released",
              ...(coverage.allExemptOnly ? {} : { releasedAt: now }),
              archivedAt: now,
            }
          : {}),
      });
      if (updated) {
        updatedCount += 1;
        this.journal.append({
          type: "taskCard.updated",
          projectId: project.id,
          ...(updated.subAgentId ? { subAgentId: updated.subAgentId } : {}),
          payload: { card: updated },
        });
      }
    }
    return updatedCount;
  }

  private computeAncestorSatisfiedChannels(
    project: Pick<ProjectRecord, "rootPath">,
    card: Pick<TaskCardDTO, "mergedCommit">,
    formalChannels: readonly ReleaseProfileDTO[],
  ): string[] {
    if (!card.mergedCommit || !project.rootPath) return [];
    const satisfied: string[] = [];
    for (const ch of formalChannels) {
      const wmCommit = ch.lastReleaseCommit?.trim();
      if (!wmCommit) continue;
      if (this.topology.isAncestor(project.rootPath, card.mergedCommit, wmCommit)) {
        satisfied.push(normalizeChannelId(ch.id));
      }
    }
    return satisfied;
  }

  /**
   * Computes `ProjectSummaryDTO.releaseSync` synchronously via `GitHeadTopologyCache` (`~0.07 ms` hot).
   * Zero background timers, zero `fs.watch`, zero extra client RPCs.
   */
  public computeProjectReleaseSyncSummary(
    project: ProjectRecord,
  ): ProjectReleaseSyncSummaryDTO | undefined {
    if (!isProjectGitDevRepo(project)) return undefined;

    this.reconcileLocalArtifactWatermarksForProject(project);

    const headCommit = this.topology.getHeadCommit(project.rootPath);
    const hasManifest = hasProjectReleasesManifest(project.rootPath);
    let sniffAvailable = false;
    let sniffChannelNames: string[] | undefined;

    if (!hasManifest && project.rootPath) {
      const sniffed = sniffProjectReleaseChannels(project.rootPath);
      const hasPortableOnly = existsSync(join(project.rootPath, "scripts", "package-portable.ps1"));
      const isMulti = sniffed.length >= 2;
      const isSharperSingle =
        sniffed.length === 1 &&
        sniffed[0]!.mode === "script" &&
        (project.releaseProfiles?.length ?? 0) === 0 &&
        !hasPortableOnly;
      if (isMulti || isSharperSingle) {
        sniffAvailable = true;
        sniffChannelNames = sniffed.map((c) => c.name);
      }
    }

    const formalChannels = resolveProjectFormalChannels(project, this.repos.releaseChannels);
    const wmRows = this.repos.releaseChannels.listByProject(project.id);
    const pendingCards = this.repos.taskCards.listMergedUnreleased(project.id);
    const packagingReleases = this.repos.releases.list({
      projectId: project.id,
      status: "packaging",
      limit: 20,
    });

    // Lazily load tracked SHAs only if at least one channel is behind HEAD (avoids unnecessary DB scan when synced)
    let trackedShas: Set<string> | null = null;
    const getTrackedShas = (): Set<string> => {
      if (trackedShas) return trackedShas;
      trackedShas = new Set<string>();
      const allCards = this.repos.taskCards.list({ projectId: project.id, limit: 500 });
      for (const c of allCards) {
        if (c.mergedCommit) trackedShas.add(c.mergedCommit.toLowerCase());
        for (const sha of c.commits) trackedShas.add(sha.toLowerCase());
      }
      return trackedShas;
    };

    const channels: ChannelWatermarkStatusDTO[] = formalChannels.map((ch) => {
      const chId = normalizeChannelId(ch.id);
      const wm = findMatchingWatermark(wmRows, ch);
      const lastReleaseCommit = wm?.lastReleaseCommit ?? ch.lastReleaseCommit ?? null;
      const lastReleaseCode = wm?.lastReleaseCode ?? null;
      const lastReleasedAt = wm?.lastReleasedAt ?? null;
      const version =
        wm?.version ??
        ch.version ??
        extractVersionFromSource(project.rootPath, ch.versionSource, this.annaHome) ??
        null;
      const versionState = this.resolveChannelVersionState(
        project,
        ch,
        wm?.version ?? ch.version ?? null,
      );

      const isPackaging = packagingReleases.some(
        (rel) =>
          (rel.profileId && channelMatchesIdentifier(ch, rel.profileId)) ||
          (formalChannels.length === 1 && !rel.profileId),
      );

      // Count `merged_unreleased` cards that still require THIS channel
      let behindCards = 0;
      for (const card of pendingCards) {
        if (headCommit && card.mergedCommit && !this.topology.isAncestor(project.rootPath, card.mergedCommit, headCommit)) {
          continue;
        }
        const ancestorSatisfied =
          lastReleaseCommit &&
          card.mergedCommit &&
          this.topology.isAncestor(project.rootPath, card.mergedCommit, lastReleaseCommit)
            ? [chId]
            : [];
        const cov = computeCardChannelCoverage(card, formalChannels, ancestorSatisfied);
        if (cov.remaining.includes(chId)) {
          behindCards += 1;
        }
      }

      let behindCommits: number | null = null;
      let untrackedAffectingCommits = 0;

      if (headCommit && lastReleaseCommit) {
        if (commitsMatch(lastReleaseCommit, headCommit)) {
          behindCommits = 0;
        } else {
          const range = this.topology.getRangeDetails(project.rootPath, lastReleaseCommit);
          behindCommits = range.commitCount;
          if (range.commits.length > 0) {
            const tracked = getTrackedShas();
            for (const c of range.commits) {
              const lower = c.sha.toLowerCase();
              const isTracked =
                tracked.has(lower) ||
                Array.from(tracked).some((t) => t.startsWith(lower) || lower.startsWith(t));
              if (isTracked) continue;
              if (c.files.length > 0 && isDocsOrTestsOnlyChangedFiles(c.files)) continue;
              if (
                (c.files.length === 0 && !isStrictPathsChannel(ch)) ||
                (c.files.length > 0 &&
                  doesAnyFileAffectChannel(c.files, ch, formalChannels, matchWithBunGlob))
              ) {
                untrackedAffectingCommits += 1;
              }
            }
          }
        }
      }

      const state = classifyChannelSyncState({
        isPackaging,
        lastReleaseCommit,
        headCommit,
        behindCards,
        untrackedAffectingCommits,
      });

      return {
        id: ch.id,
        name: ch.name,
        ...(ch.description ? { description: ch.description } : {}),
        mode: ch.mode,
        kind: ch.kind ?? null,
        source: (wm?.source ?? ch.source ?? "declared") as ReleaseChannelSource,
        version,
        currentVersion: versionState.currentVersion,
        nextVersion: versionState.nextVersion,
        versionPolicy: versionState.versionPolicy,
        ...(ch.postPublishSteps && ch.postPublishSteps.length > 0
          ? { postPublishSteps: ch.postPublishSteps }
          : {}),
        lastReleaseCode,
        lastReleaseCommit,
        lastReleasedAt,
        behindCards,
        behindCommits,
        untrackedAffectingCommits,
        state,
      };
    });

    return {
      headCommit,
      hasManifest,
      sniffAvailable,
      ...(sniffChannelNames && sniffChannelNames.length > 0 ? { sniffChannelNames } : {}),
      channels,
    };
  }

  /**
   * Cleans up any releases stranded in `packaging` status by a prior crashed daemon process.
   */
  public reconcileStalePackagingReleasesOnBoot(): number {
    const stale = this.repos.releases.list({ status: "packaging", limit: 200 });
    let reconciled = 0;
    for (const rel of stale) {
      if (this.inFlightProjectIds.has(rel.projectId)) continue;
      if (this.inFlightAgentReleaseByProject.get(rel.projectId) === rel.id) continue;
      if (this.inFlightScriptReleaseByProject.get(rel.projectId) === rel.id) continue;
      const updated = this.repos.releases.update(rel.id, {
        status: "failed",
        liveSummary: null,
        errorMessage: "Daemon restarted while release packaging was in progress",
      });
      if (updated) {
        reconciled += 1;
        this.journal.append({
          type: "release.updated",
          projectId: rel.projectId,
          payload: { release: updated },
        });
      }
      if (rel.releaseAgentId) {
        const sa = this.repos.subAgents.getById(rel.releaseAgentId);
        if (sa && sa.activeReleaseId === rel.id) {
          this.repos.subAgents.update(sa.id, { activeReleaseId: null });
        }
      }
    }
    return reconciled;
  }

  public archiveRelease(releaseId: string): ReleaseDTO {
    const rel = this.repos.releases.getById(releaseId);
    if (!rel) {
      throw new AnnaRpcError("NOT_FOUND", `Release ${releaseId} not found`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (rel.status !== "released") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Release ${rel.code} cannot be archived while in status '${rel.status}'`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    if (rel.archivedAt && rel.archivedAt > 0) {
      return rel;
    }
    const updated = this.repos.releases.update(rel.id, { archivedAt: Date.now() })!;
    this.journal.append({
      type: "release.updated",
      projectId: updated.projectId,
      payload: { release: updated },
    });
    return updated;
  }

  public archiveExpiredReleases(nowMs = Date.now()): number {
    const ttlMs = releaseAutoArchiveMs(this.repos.settings.getReleaseAutoArchiveHours());
    const cutoff = nowMs - ttlMs;
    if (cutoff <= 0) return 0;
    const expired = this.repos.releases.listExpiredUnarchived(cutoff);
    let count = 0;
    for (const rel of expired) {
      const updated = this.repos.releases.update(rel.id, { archivedAt: nowMs });
      if (updated) {
        count += 1;
        this.journal.append({
          type: "release.updated",
          projectId: updated.projectId,
          payload: { release: updated },
        });
      }
    }
    return count;
  }

  public onReleaseAgentProgress(releaseId: string, summary: string): ReleaseDTO | null {
    const rel = this.repos.releases.getById(releaseId);
    if (!rel || rel.status !== "packaging") return null;
    const clean = summary.replace(/\s+/g, " ").trim().slice(0, 160);
    if (!clean) return rel;
    const updated = this.repos.releases.update(rel.id, { liveSummary: clean });
    if (updated) {
      this.journal.append({
        type: "release.updated",
        projectId: updated.projectId,
        payload: { release: updated },
      });
    }
    return updated;
  }

  private getProjectOrThrow(projectId: string): ProjectRecord {
    const project = this.repos.projects.getById(projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project ${projectId} not found`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    return project;
  }

  /**
   * Resolves a channel's current single-source-of-truth version and predicted next version
   * according to its effective `versionPolicy` (defaults to `{ bump: "none" }`).
   */
  private resolveChannelVersionState(
    project: Pick<ProjectRecord, "rootPath">,
    profile: ReleaseProfileDTO | null | undefined,
    fallbackVersion?: string | null,
    explicitVersion?: string | null,
  ): {
    currentVersion: string | null;
    nextVersion: string | null;
    versionPolicy: ReleaseVersionPolicyDTO;
    willBump: boolean;
  } {
    const versionPolicy = resolveEffectiveVersionPolicy(profile);
    const rawSourceVersion = profile?.versionSource
      ? readRawVersionFromSource(project.rootPath, profile.versionSource, this.annaHome)
      : null;
    const currentVersion =
      rawSourceVersion ??
      (fallbackVersion?.trim() || null) ??
      (profile?.version?.trim() || null) ??
      null;
    const plan = resolveChannelVersionPlan(currentVersion, versionPolicy, explicitVersion);
    return {
      currentVersion: plan.currentVersion,
      nextVersion: plan.nextVersion,
      versionPolicy,
      willBump: plan.willBump,
    };
  }

  /**
   * Computes the release version for a channel and, when `versionPolicy.bump !== "none"` on a formal
   * channel with `versionSource`, atomically updates the `versionSource` file before packaging.
   * Channels with `bump === "none"` (including local/preview & all legacy manifests without `versionPolicy`)
   * never modify any file on disk.
   */
  private prepareReleaseVersionBump(input: {
    project: ProjectRecord;
    profile: ReleaseProfileDTO | null;
    explicitVersion?: string | null;
    fallbackVersion?: string | null;
  }): {
    resolvedVersion: string | null;
    previousVersion: string | null;
    versionPolicy: ReleaseVersionPolicyDTO;
    versionWrite: VersionSourceWriteResult | null;
  } {
    const { project, profile, explicitVersion, fallbackVersion } = input;
    const versionState = this.resolveChannelVersionState(
      project,
      profile,
      fallbackVersion,
      explicitVersion,
    );

    if (versionState.versionPolicy.bump === "none") {
      const resolvedVersion =
        explicitVersion?.trim() ||
        extractVersionFromSource(project.rootPath, profile?.versionSource, this.annaHome) ||
        fallbackVersion?.trim() ||
        null;
      return {
        resolvedVersion,
        previousVersion: versionState.currentVersion,
        versionPolicy: versionState.versionPolicy,
        versionWrite: null,
      };
    }

    const targetVersion = versionState.nextVersion ?? versionState.currentVersion;
    if (targetVersion && profile?.versionSource) {
      try {
        const versionWrite = writeVersionToSource(
          project.rootPath,
          profile.versionSource,
          targetVersion,
          this.annaHome,
        );
        return {
          resolvedVersion: targetVersion,
          previousVersion: versionWrite.previousVersion ?? versionState.currentVersion,
          versionPolicy: versionState.versionPolicy,
          versionWrite,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          `Failed to update versionSource '${profile.versionSource}' to '${targetVersion}': ${msg}`,
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
    }

    return {
      resolvedVersion: targetVersion,
      previousVersion: versionState.currentVersion,
      versionPolicy: versionState.versionPolicy,
      versionWrite: null,
    };
  }

  private rollbackVersionWrite(write: VersionSourceWriteResult | null | undefined): void {
    if (!write || !write.updated) return;
    try {
      restoreVersionSourceContent(write.absPath, write.previousContent);
    } catch (err) {
      console.warn(
        `[annad] [release] failed to roll back versionSource ${write.absPath}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  /**
   * Resolves a target channel/profile by ID, alias, or name.
   * Implements Tier-3 Organic Growth (§3.3): never throws `NOT_FOUND` for a new undeclared
   * channelId — synthesizes an `organic` channel ready to grow on first `record` or `confirm`.
   */
  private resolveSelectedProfile(
    project: ProjectRecord,
    profileId?: string | null,
    opts?: { defaultMode?: ReleaseProfileMode; channelName?: string },
  ): {
    effectiveProfiles: ReleaseProfileDTO[];
    selectedProfile: ReleaseProfileDTO | null;
    isOrganicNew: boolean;
  } {
    const effectiveProfiles = resolveEffectiveProjectReleaseProfiles(project, this.repos.releaseChannels);
    const cleanId = profileId?.trim() ?? "";
    if (cleanId) {
      const matched = effectiveProfiles.find((p) => channelMatchesIdentifier(p, cleanId));
      if (matched) {
        return { effectiveProfiles, selectedProfile: matched, isOrganicNew: false };
      }
      if (cleanId.toLowerCase() === "milestone") {
        return {
          effectiveProfiles,
          selectedProfile: {
            id: "milestone",
            name: "里程碑归档",
            mode: "milestone",
            kind: "release",
            settlesCards: true,
            packageCmd: null,
            releasePrompt: null,
            lastReleaseCommit: null,
            source: "fallback",
          },
          isOrganicNew: false,
        };
      }
      if (cleanId.toLowerCase() === "default") {
        const wm = this.repos.releaseChannels.get(project.id, "default");
        return {
          effectiveProfiles,
          selectedProfile: {
            id: "default",
            name: opts?.channelName?.trim() || "默认版本",
            mode: wm?.mode ?? opts?.defaultMode ?? "milestone",
            kind: wm?.kind ?? "release",
            settlesCards: true,
            packageCmd: null,
            releasePrompt: null,
            lastReleaseCommit: wm?.lastReleaseCommit ?? null,
            version: wm?.version ?? null,
            source: "fallback",
          },
          isOrganicNew: false,
        };
      }
      // Tier-3 Organic Growth (§3.3)
      const slug =
        cleanId
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 48) || cleanId.toLowerCase();
      const organicProfile: ReleaseProfileDTO = {
        id: slug,
        name: (opts?.channelName?.trim() || cleanId).slice(0, 60),
        mode: opts?.defaultMode ?? "record",
        kind: "release",
        settlesCards: true,
        packageCmd: null,
        releasePrompt: null,
        lastReleaseCommit: null,
        source: "organic",
      };
      return {
        effectiveProfiles: [...effectiveProfiles, organicProfile],
        selectedProfile: organicProfile,
        isOrganicNew: true,
      };
    }
    if (effectiveProfiles.length > 0) {
      return { effectiveProfiles, selectedProfile: effectiveProfiles[0]!, isOrganicNew: false };
    }
    return { effectiveProfiles, selectedProfile: null, isOrganicNew: false };
  }

  /**
   * Computes Git-reconciled Release preview via `GitHeadTopologyCache` (`0.07 ms` hot path).
   */
  public async previewRelease(
    projectId: string,
    requestedChannels?: string[],
    profileId?: string,
  ): Promise<ReleasePreviewDTO> {
    const project = this.getProjectOrThrow(projectId);
    const { effectiveProfiles, selectedProfile } = this.resolveSelectedProfile(project, profileId);
    const formalChannels = resolveProjectFormalChannels(project, this.repos.releaseChannels);
    const configuredChannels =
      formalChannels.length > 1
        ? formalChannels.map((c) => normalizeChannelId(c.id))
        : resolveProjectReleaseChannels(project);

    const wm = selectedProfile
      ? findMatchingWatermark(this.repos.releaseChannels.listByProject(projectId), selectedProfile)
      : this.repos.releaseChannels.get(projectId, "default");

    const lastProfileRelease = selectedProfile
      ? this.repos.releases.getLatestReleased(projectId, selectedProfile.id)
      : null;
    const lastAnyRelease = this.repos.releases.getLatestReleased(projectId);
    const lastRelease =
      selectedProfile && formalChannels.length > 1
        ? lastProfileRelease
        : (lastProfileRelease ?? lastAnyRelease);
    const lastReleaseCommit =
      wm?.lastReleaseCommit?.trim() ||
      selectedProfile?.lastReleaseCommit?.trim() ||
      lastRelease?.targetCommit ||
      null;

    const headCommit = this.topology.getHeadCommit(project.rootPath);

    const candidates = this.repos.taskCards.listMergedUnreleased(projectId);
    const normalizedRequested = Array.from(
      new Set(
        (requestedChannels ?? [])
          .map((c) => canonicalizeChannelId(c, formalChannels))
          .filter(Boolean),
      ),
    );
    const profileKey = selectedProfile ? normalizeChannelId(selectedProfile.id) : "";
    const isSelectedFormal = selectedProfile ? isFormalSettlingChannel(selectedProfile) : true;

    const eligibleCards: TaskCardDTO[] = [];
    for (const card of candidates) {
      if (headCommit && card.mergedCommit) {
        if (!this.topology.isAncestor(project.rootPath, card.mergedCommit, headCommit)) {
          continue;
        }
      }

      if (profileKey && isSelectedFormal && formalChannels.length > 1) {
        const ancestorSatisfied =
          lastReleaseCommit &&
          card.mergedCommit &&
          this.topology.isAncestor(project.rootPath, card.mergedCommit, lastReleaseCommit)
            ? [profileKey]
            : [];
        const coverage = computeCardChannelCoverage(card, formalChannels, ancestorSatisfied);
        if (!coverage.remaining.includes(profileKey)) {
          continue;
        }
      } else if (
        profileKey &&
        effectiveProfiles.length > 1 &&
        card.releasedChannels.some((ch) => canonicalizeChannelId(ch, formalChannels) === profileKey)
      ) {
        continue;
      }

      if (configuredChannels.length > 0 && normalizedRequested.length > 0 && card.affectedChannels.length > 0) {
        const coverage = computeCardChannelCoverage(card, formalChannels);
        const targets = coverage.remaining.length > 0 ? coverage.remaining : coverage.required;
        if (targets.length > 0 && !targets.some((ch) => normalizedRequested.includes(ch))) {
          continue;
        }
      }
      eligibleCards.push(card);
    }

    const inferredSet = new Set<string>();
    if (configuredChannels.length > 0) {
      for (const card of eligibleCards) {
        const cov = computeCardChannelCoverage(card, formalChannels);
        for (const ch of cov.remaining) {
          if (configuredChannels.includes(ch)) inferredSet.add(ch);
        }
      }
      if (inferredSet.size === 0 && eligibleCards.length > 0) {
        for (const ch of configuredChannels) inferredSet.add(ch);
      }
    }
    const inferredChannels = configuredChannels.filter((ch) => inferredSet.has(ch));

    // Detect untracked direct commits since channel's lastReleaseCommit via cached range details
    const untrackedCommits: ReleaseUntrackedCommitDTO[] = [];
    if (headCommit && project.rootPath && existsSync(project.rootPath)) {
      const range = this.topology.getRangeDetails(project.rootPath, lastReleaseCommit);
      if (range.commits.length > 0) {
        const allProjectCards = this.repos.taskCards.list({ projectId, limit: 500 });
        const trackedShas = new Set<string>();
        for (const c of allProjectCards) {
          if (c.mergedCommit) trackedShas.add(c.mergedCommit.toLowerCase());
          for (const sha of c.commits) trackedShas.add(sha.toLowerCase());
        }
        for (const c of range.commits) {
          const lower = c.sha.toLowerCase();
          const isTracked =
            trackedShas.has(lower) ||
            Array.from(trackedShas).some((t) => t.startsWith(lower) || lower.startsWith(t));
          if (isTracked) continue;
          if (
            selectedProfile &&
            formalChannels.length > 1 &&
            c.files.length > 0 &&
            (isDocsOrTestsOnlyChangedFiles(c.files) ||
              !doesAnyFileAffectChannel(c.files, selectedProfile, formalChannels, matchWithBunGlob))
          ) {
            continue;
          }
          untrackedCommits.push({ sha: c.sha, subject: c.subject });
        }
      }
    }

    const canRelease = Boolean(
      headCommit && (eligibleCards.length > 0 || (lastReleaseCommit && untrackedCommits.length > 0)),
    );
    const versionState = this.resolveChannelVersionState(
      project,
      selectedProfile,
      wm?.version ?? selectedProfile?.version ?? lastRelease?.version ?? null,
    );

    return {
      projectId,
      projectName: project.name,
      headCommit,
      lastReleaseCommit,
      lastReleaseCode: wm?.lastReleaseCode ?? lastRelease?.code ?? null,
      profileId: selectedProfile?.id ?? null,
      profileName: selectedProfile?.name ?? null,
      profileMode: selectedProfile?.mode ?? (effectiveProfiles.length === 0 ? "milestone" : null),
      currentVersion: versionState.currentVersion,
      nextVersion: versionState.nextVersion,
      versionPolicy: versionState.versionPolicy,
      versionSource: selectedProfile?.versionSource ?? null,
      ...(selectedProfile?.postPublishSteps && selectedProfile.postPublishSteps.length > 0
        ? { postPublishSteps: selectedProfile.postPublishSteps }
        : {}),
      configuredChannels,
      inferredChannels,
      cards: eligibleCards,
      untrackedCommits,
      canRelease,
    };
  }

  /**
   * Atomically settles a release into `released` inside ONE SQLite transaction (§2.4):
   * - Updates `R-xxx` to `released` with version, artifacts & summary
   * - Upserts independent channel watermark in `project_release_channels` (retiring fallback `default` if named)
   * - Dual-writes `lastReleaseCommit` ONLY onto existing `projects.release_profiles_json` entries for `.prev` safety
   *   (NEVER copying `.anna/releases.json` `packageCmd` into SQLite!)
   * - Sweeps ONLY cards covered by THIS channel, flipping `status = 'released'` ONLY when `required(c) ⊆ covered(c)`!
   */
  private settleReleaseAtomically(input: {
    project: ProjectRecord;
    release: ReleaseDTO;
    cardIds: string[];
    effectiveChannels: string[];
    configuredChannels: string[];
    configuredProfiles: ReleaseProfileDTO[];
    artifacts: ReleaseArtifactCheckDTO[];
    summaryMd?: string | null;
    version?: string | null;
    channelProfile?: ReleaseProfileDTO | null;
    deferCardSettlement?: boolean;
  }): { release: ReleaseDTO; archivedCardIds: string[] } {
    const {
      project,
      release,
      cardIds,
      effectiveChannels,
      configuredChannels,
      configuredProfiles,
      artifacts,
      deferCardSettlement,
    } = input;
    const now = Date.now();
    const updatedCards: TaskCardDTO[] = [];
    const archivedCardIds: string[] = [];

    const settlesCards = release.settlesCards !== false && release.profileKind !== "preview";
    const immediateArchive = this.repos.settings.getReleaseAutoArchiveHours() === 0;

    const rawChannelId = (release.profileId ?? effectiveChannels[0] ?? "default").trim();
    const channelId =
      rawChannelId.toLowerCase() === "milestone" && configuredProfiles.length === 0
        ? "default"
        : normalizeChannelId(rawChannelId || "default");

    const matchedProfile =
      input.channelProfile ??
      configuredProfiles.find((p) => channelMatchesIdentifier(p, channelId)) ??
      null;

    const resolvedVersion =
      input.version?.trim() ||
      release.version?.trim() ||
      extractVersionFromSource(project.rootPath, matchedProfile?.versionSource, this.annaHome) ||
      null;

    const settledRelease = this.sqlite.transaction(() => {
      const released = this.repos.releases.update(release.id, {
        status: "released",
        artifacts,
        liveSummary: null,
        errorMessage: null,
        ...(resolvedVersion ? { version: resolvedVersion } : {}),
        ...(input.summaryMd !== undefined ? { summaryMd: input.summaryMd } : {}),
        releasedAt: now,
        ...(immediateArchive ? { archivedAt: now } : {}),
      })!;

      // 1. Advance independent watermark in `project_release_channels` FIRST so ancestor check sees it
      if (settlesCards) {
        this.repos.releaseChannels.upsert({
          projectId: project.id,
          channelId,
          displayName: matchedProfile?.name ?? release.profileName ?? (channelId === "default" ? "默认版本" : channelId),
          mode: matchedProfile?.mode ?? release.profileMode ?? "script",
          kind: matchedProfile?.kind ?? release.profileKind ?? null,
          source: matchedProfile?.source ?? (channelId === "default" ? "fallback" : "organic"),
          version: resolvedVersion,
          lastReleaseId: released.id,
          lastReleaseCode: released.code,
          lastReleaseCommit: released.targetCommit,
          lastReleasedAt: now,
          artifacts,
          retiredAt: null,
        });

        // Retire virtual `default` fallback when a real named channel is settled
        if (channelId !== "default" && channelId !== "milestone") {
          const defaultRow = this.repos.releaseChannels.get(project.id, "default");
          if (defaultRow && defaultRow.source === "fallback" && !defaultRow.retiredAt) {
            this.repos.releaseChannels.retire(project.id, "default", now);
          }
        }
      }

      // 2. Dual-write watermark onto EXISTING `projects.release_profiles_json` entries ONLY (`.prev` rollback safety
      //    without ever shadowing `.anna/releases.json` `packageCmd`!)
      if (release.profileId && project.releaseProfiles.some((p) => channelMatchesIdentifier(p, release.profileId!))) {
        this.repos.projects.updateReleaseProfileWatermark(
          project.id,
          release.profileId,
          release.targetCommit,
          null,
        );
      }

      // 3. Per-channel exact card coverage & settlement (§2.4 — fixes `configuredProfiles.length > 0 ? true` bug!)
      if (settlesCards) {
        const formalChannels = resolveProjectFormalChannels(project, this.repos.releaseChannels);
        // Legacy fallback: when formalChannels is only `default` but `configuredChannels` has explicit legacy channels
        const coverageChannels: Array<{ id: string; aliases?: readonly string[] }> =
          formalChannels.length > 1
            ? formalChannels
            : configuredChannels.length > 1
              ? configuredChannels.map((id) => ({ id }))
              : formalChannels;

        const canonicalReleasedId = canonicalizeChannelId(channelId, coverageChannels);
        const addedSet = new Set<string>();
        if (canonicalReleasedId) addedSet.add(canonicalReleasedId);
        for (const ch of effectiveChannels) {
          const c = canonicalizeChannelId(ch, coverageChannels);
          if (c) addedSet.add(c);
        }

        for (const cardId of cardIds) {
          const fresh = this.repos.taskCards.getById(cardId);
          if (!fresh || fresh.status !== "merged_unreleased") continue;

          // Only apply this channel's release to cards that actually require this channel (or all cards on single-channel repos)
          const preCoverage = computeCardChannelCoverage(fresh, coverageChannels);
          const relevantToThisChannel =
            coverageChannels.length <= 1 ||
            preCoverage.required.length === 0 ||
            Array.from(addedSet).some((cid) => preCoverage.required.includes(cid));
          if (!relevantToThisChannel) continue;

          const mergedReleasedChannels = Array.from(
            new Set([
              ...fresh.releasedChannels.map((c) => canonicalizeChannelId(c, coverageChannels)),
              ...Array.from(addedSet).filter(
                (cid) => preCoverage.required.length === 0 || preCoverage.required.includes(cid),
              ),
            ]),
          ).filter(Boolean);

          const nextReceipts: Record<string, TaskCardChannelReleaseEntryDTO> = {
            ...(fresh.channelReleases ?? {}),
          };
          for (const cid of addedSet) {
            if (preCoverage.required.length === 0 || preCoverage.required.includes(cid)) {
              nextReceipts[cid] = {
                releaseId: released.id,
                releaseCode: released.code,
                version: resolvedVersion,
                releasedAt: now,
              };
            }
          }

          const ancestorSatisfied = this.computeAncestorSatisfiedChannels(project, fresh, formalChannels);
          const postCoverage = computeCardChannelCoverage(
            {
              affectedChannels: fresh.affectedChannels,
              releasedChannels: mergedReleasedChannels,
              exemptedChannels: fresh.exemptedChannels,
            },
            coverageChannels,
            ancestorSatisfied,
          );

          const allCovered = !deferCardSettlement && postCoverage.allCovered;

          if (allCovered) {
            const updated = this.repos.taskCards.update(fresh.id, {
              status: postCoverage.allExemptOnly ? "archived" : "released",
              releaseId: released.id,
              releasedChannels: mergedReleasedChannels,
              channelReleases: nextReceipts,
              ...(postCoverage.allExemptOnly ? {} : { releasedAt: now }),
              archivedAt: now,
            })!;
            updatedCards.push(updated);
            archivedCardIds.push(updated.id);
          } else {
            const updated = this.repos.taskCards.update(fresh.id, {
              releasedChannels: mergedReleasedChannels,
              channelReleases: nextReceipts,
            })!;
            updatedCards.push(updated);
          }
        }
      }

      return released;
    });

    for (const card of updatedCards) {
      this.journal.append({
        type: "taskCard.updated",
        projectId: project.id,
        ...(card.subAgentId ? { subAgentId: card.subAgentId } : {}),
        payload: { card },
      });
    }
    this.syncMobileOtaArtifactsToRuntimeDir({
      project,
      channelId,
      effectiveChannels,
      artifacts,
    });
    this.broadcastProjectUpdated(project);
    this.journal.append({
      type: "release.completed",
      projectId: project.id,
      payload: { release: settledRelease, archivedCardIds },
    });
    this.onReleaseCompleted?.(settledRelease);

    return { release: settledRelease, archivedCardIds };
  }

  /**
   * Objective triple-gate release recording (`release.record` / `anna_manage_release(action: "record")`) (§4):
   * - Gate 1: Verify `targetCommit` exists & is reachable on `integrationBranch` (rejects unmerged worktree commits).
   * - Gate 2: Verify at least one real artifact (local path / `~/.anna/plugins/<id>` / glob / `dist/portable-ready`
   *   via 1 MiB streaming SHA-256, OR non-trivial 64-char hex SHA-256 `remoteArtifacts`), unless channel is `milestone`.
   * - Gate 3: Atomically settle `R-xxx (settlementKind='record')`, advance channel watermark (organically growing
   *   undeclared channel & retiring virtual `default`), settle covered cards, and optionally persist to `.anna/releases.json`.
   */
  public async recordRelease(
    input: ReleaseRecordParamsDTO & { recordedBy?: string },
  ): Promise<{
    release: ReleaseDTO;
    archivedCardIds: string[];
    channel: ChannelWatermarkStatusDTO | null;
    project: ProjectSummaryDTO | null;
  }> {
    const project = this.getProjectOrThrow(input.projectId);
    const rawChannelId = (input.channelId ?? "").trim();
    if (!rawChannelId) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "channelId is required for release.record",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const { effectiveProfiles, selectedProfile } = this.resolveSelectedProfile(project, rawChannelId, {
      defaultMode: "record",
      channelName: input.channelName,
    });
    if (!selectedProfile) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Unable to resolve channel '${rawChannelId}'`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    // ---- Gate 1: Git Integration Branch Commit Reachability ----
    const requestedCommit =
      input.targetCommit?.trim() || this.topology.getHeadCommit(project.rootPath) || "";
    const commitCheck = this.topology.verifyCommitReachableOnBranch(
      project.rootPath,
      requestedCommit,
      project.integrationBranch,
    );
    if (!commitCheck.valid || !commitCheck.fullSha) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        commitCheck.reason ?? "Invalid targetCommit for release.record",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const targetCommit = commitCheck.fullSha;

    // ---- Gate 2: Objective Artifact & Streaming 1 MiB SHA-256 Verification ----
    const localSpecs =
      input.artifactPaths && input.artifactPaths.length > 0
        ? input.artifactPaths
        : (selectedProfile.artifactPaths ?? []);
    const remoteSpecs: ReleaseRemoteArtifactDTO[] = input.remoteArtifacts ?? [];
    const isMilestone = selectedProfile.mode === "milestone";

    if (!isMilestone && localSpecs.length === 0 && remoteSpecs.length === 0) {
      throw new AnnaRpcError(
        "ARTIFACT_VERIFICATION_FAILED",
        `Release record for '${selectedProfile.id}' requires at least one verified local artifactPaths or remoteArtifacts digest`,
        JSON_RPC_ERRORS.APP_ERROR,
      );
    }

    const verifiedArtifacts: ReleaseArtifactCheckDTO[] = [];
    let detectedVersion: string | null = null;

    for (const rawSpec of localSpecs) {
      const resolved = resolveArtifactSpec(project.rootPath, rawSpec, this.annaHome);
      if (!resolved.resolvedPath) {
        throw new AnnaRpcError(
          "ARTIFACT_VERIFICATION_FAILED",
          `Artifact not found for channel '${selectedProfile.id}': ${rawSpec}`,
          JSON_RPC_ERRORS.APP_ERROR,
        );
      }

      const absPath = resolved.resolvedPath;
      const verifiedLocal = this.verifyLocalArtifactEvidence({
        channelId: selectedProfile.id,
        absPath,
        isDirectory: resolved.isDirectory,
        targetCommit,
        projectRoot: project.rootPath,
      });
      if (verifiedLocal.version && !detectedVersion) {
        detectedVersion = verifiedLocal.version;
      }
      verifiedArtifacts.push(verifiedLocal.check);
    }

    for (const remote of remoteSpecs) {
      const rPath = (remote.path ?? "").trim();
      if (!rPath) {
        throw new AnnaRpcError(
          "ARTIFACT_VERIFICATION_FAILED",
          "Remote artifact path cannot be empty",
          JSON_RPC_ERRORS.APP_ERROR,
        );
      }
      if (typeof remote.sizeBytes !== "number" || !Number.isFinite(remote.sizeBytes) || remote.sizeBytes <= 0) {
        throw new AnnaRpcError(
          "ARTIFACT_VERIFICATION_FAILED",
          `Remote artifact '${rPath}' must have sizeBytes > 0`,
          JSON_RPC_ERRORS.APP_ERROR,
        );
      }
      if (!isValidNonTrivialSha256(remote.sha256)) {
        throw new AnnaRpcError(
          "ARTIFACT_VERIFICATION_FAILED",
          `Remote artifact '${rPath}' has invalid or trivial SHA-256 digest`,
          JSON_RPC_ERRORS.APP_ERROR,
        );
      }
      verifiedArtifacts.push({
        channel: selectedProfile.id,
        path: rPath,
        sha256: remote.sha256.trim().toLowerCase(),
        sizeBytes: Math.round(remote.sizeBytes),
        verified: true,
        reason: remote.host?.trim() ? `remote:${remote.host.trim()}` : "remote",
      });
    }

    if (!isMilestone && verifiedArtifacts.length === 0) {
      throw new AnnaRpcError(
        "ARTIFACT_VERIFICATION_FAILED",
        `No verified artifact evidence found for channel '${selectedProfile.id}'`,
        JSON_RPC_ERRORS.APP_ERROR,
      );
    }

    // Resolve version label (explicit -> artifact manifest -> versionSource -> latest Git tag)
    const resolvedVersion =
      input.version?.trim() ||
      detectedVersion ||
      extractVersionFromSource(project.rootPath, selectedProfile.versionSource, this.annaHome) ||
      null;

    // Collect eligible `merged_unreleased` cards reachable from `targetCommit`
    const candidates = this.repos.taskCards.listMergedUnreleased(project.id);
    const eligibleCardIds: string[] = [];
    for (const card of candidates) {
      if (card.mergedCommit && !this.topology.isAncestor(project.rootPath, card.mergedCommit, targetCommit)) {
        continue;
      }
      eligibleCardIds.push(card.id);
    }

    const prevWatermark =
      findMatchingWatermark(this.repos.releaseChannels.listByProject(project.id), selectedProfile)
        ?.lastReleaseCommit ??
      selectedProfile.lastReleaseCommit ??
      null;

    // ---- Gate 3: Single-Transaction Atomic Settlement ----
    const { seq, code } = this.repos.projects.allocateReleaseSeq(project.id);
    const created = this.repos.releases.create({
      projectId: project.id,
      seq,
      code,
      status: "packaging",
      profileId: selectedProfile.id,
      profileName: selectedProfile.name,
      profileMode: selectedProfile.mode,
      profileKind: selectedProfile.kind ?? "release",
      settlesCards: !isPreviewReleaseProfile(selectedProfile),
      version: resolvedVersion,
      settlementKind: "record",
      recordedBy: input.recordedBy ?? "user",
      targetCommit,
      prevReleaseCommit: prevWatermark,
      channels: [selectedProfile.id],
      cardIds: eligibleCardIds,
      untrackedCommits: [],
      summaryMd: input.summaryMd?.trim() || null,
      artifacts: verifiedArtifacts,
    });

    const settled = this.settleReleaseAtomically({
      project,
      release: created,
      cardIds: eligibleCardIds,
      effectiveChannels: [selectedProfile.id],
      configuredChannels: resolveProjectReleaseChannels(project),
      configuredProfiles: effectiveProfiles,
      artifacts: verifiedArtifacts,
      summaryMd: input.summaryMd?.trim() || null,
      version: resolvedVersion,
      channelProfile: selectedProfile,
    });

    // Optional manifest persistence (`persistToManifest: true`)
    if (input.persistToManifest && project.rootPath && existsSync(project.rootPath)) {
      const existingDeclared = loadDeclaredReleaseChannels(project.rootPath);
      if (!existingDeclared.some((c) => channelMatchesIdentifier(c, selectedProfile.id))) {
        writeProjectReleasesManifestV2(
          project.rootPath,
          [
            ...existingDeclared,
            {
              ...selectedProfile,
              ...(input.artifactPaths && input.artifactPaths.length > 0
                ? { artifactPaths: input.artifactPaths }
                : {}),
            },
          ],
          { overwrite: true },
        );
      }
    }

    const freshProject = this.repos.projects.getById(project.id) ?? project;
    const summary = this.broadcastProjectUpdated(freshProject);
    const syncChannel =
      summary?.releaseSync?.channels.find((c) => channelMatchesIdentifier(selectedProfile, c.id)) ??
      null;

    return {
      release: settled.release,
      archivedCardIds: settled.archivedCardIds,
      channel: syncChannel,
      project: summary,
    };
  }

  /**
   * Verifies a single resolved local artifact path (file or directory) with built-in cross-checks:
   * - `dist/portable-ready` (dir or `ANNA.exe` / `build-meta.json`): enforces `buildCommit === targetCommit`
   * - `~/.anna/plugins/<id>` (dir or `anna-plugin.json`): validates JSON + non-empty `entry.module` + extracts `version`
   * - `dist/mobile/*`: extracts `webBundleVersion` / `version (versionCode)` from `version.json`
   * - All files hashed via `sha256FileStreaming` (1 MiB fixed chunk buffer, `< 2 MiB` heap spike)
   */
  private verifyLocalArtifactEvidence(input: {
    channelId: string;
    absPath: string;
    isDirectory: boolean;
    targetCommit: string;
    projectRoot: string;
  }): { check: ReleaseArtifactCheckDTO; version: string | null } {
    const { channelId, absPath, isDirectory, targetCommit, projectRoot } = input;
    const normAbs = absPath.replace(/\\/g, "/").toLowerCase();
    const portableDir = resolve(projectRoot, "dist", "portable-ready");
    const normPortableDir = portableDir.replace(/\\/g, "/").toLowerCase();

    // Case 1: Portable-ready directory or file inside it
    if (normAbs === normPortableDir || normAbs.startsWith(`${normPortableDir}/`)) {
      const inspection = inspectPrebuiltPortable(portableDir);
      if (!inspection.ready) {
        throw new AnnaRpcError(
          "ARTIFACT_VERIFICATION_FAILED",
          `Portable artifact incomplete: ${inspection.reason ?? "missing files in dist/portable-ready"}`,
          JSON_RPC_ERRORS.APP_ERROR,
        );
      }
      if (!isSameCommit(inspection.prebuiltCommit, targetCommit)) {
        throw new AnnaRpcError(
          "ARTIFACT_VERIFICATION_FAILED",
          `Portable buildCommit (${inspection.prebuiltCommit ?? "missing"}) does not match targetCommit (${targetCommit.slice(0, 8)})`,
          JSON_RPC_ERRORS.APP_ERROR,
        );
      }
      const targetFile = isDirectory ? join(portableDir, "ANNA.exe") : absPath;
      const digest = sha256FileStreaming(targetFile);
      const desktopVersion = extractVersionFromSource(projectRoot, "apps/desktop/nsh.json#version", this.annaHome);
      return {
        check: {
          channel: channelId,
          path: targetFile,
          sha256: digest.sha256,
          sizeBytes: digest.sizeBytes,
          verified: true,
          reason: inspection.prebuiltCommit ? `commit=${inspection.prebuiltCommit}` : "portable-ready",
        },
        version: desktopVersion,
      };
    }

    // Case 2: Installed plugin directory (`~/.anna/plugins/<id>`) or `anna-plugin.json`
    const pluginManifestFile = isDirectory
      ? join(absPath, "anna-plugin.json")
      : basename(absPath).toLowerCase() === "anna-plugin.json"
        ? absPath
        : null;
    if (pluginManifestFile && existsSync(pluginManifestFile)) {
      let manifest: Record<string, unknown>;
      try {
        manifest = JSON.parse(readFileSync(pluginManifestFile, "utf8")) as Record<string, unknown>;
      } catch {
        throw new AnnaRpcError(
          "ARTIFACT_VERIFICATION_FAILED",
          `Invalid plugin manifest JSON: ${pluginManifestFile}`,
          JSON_RPC_ERRORS.APP_ERROR,
        );
      }
      if (!manifest || typeof manifest.id !== "string" || !manifest.id.trim()) {
        throw new AnnaRpcError(
          "ARTIFACT_VERIFICATION_FAILED",
          `Plugin manifest missing 'id': ${pluginManifestFile}`,
          JSON_RPC_ERRORS.APP_ERROR,
        );
      }
      const pluginDir = dirname(pluginManifestFile);
      const entryObj =
        manifest.entry && typeof manifest.entry === "object"
          ? (manifest.entry as Record<string, unknown>)
          : null;
      const moduleRel = typeof entryObj?.module === "string" ? entryObj.module.trim() : "";
      let fileToHash = pluginManifestFile;
      if (moduleRel) {
        const moduleAbs = resolve(pluginDir, moduleRel);
        if (!existsSync(moduleAbs) || !statSync(moduleAbs).isFile() || statSync(moduleAbs).size <= 0) {
          throw new AnnaRpcError(
            "ARTIFACT_VERIFICATION_FAILED",
            `Installed plugin entry module missing or empty: ${moduleAbs}`,
            JSON_RPC_ERRORS.APP_ERROR,
          );
        }
        fileToHash = moduleAbs;
      }
      const digest = sha256FileStreaming(fileToHash);
      if (digest.sizeBytes <= 0) {
        throw new AnnaRpcError(
          "ARTIFACT_VERIFICATION_FAILED",
          `Plugin artifact file is empty: ${fileToHash}`,
          JSON_RPC_ERRORS.APP_ERROR,
        );
      }
      const pluginVersion =
        typeof manifest.version === "string" && manifest.version.trim()
          ? manifest.version.trim()
          : null;
      return {
        check: {
          channel: channelId,
          path: fileToHash,
          sha256: digest.sha256,
          sizeBytes: digest.sizeBytes,
          verified: true,
          reason: `plugin:${manifest.id}`,
        },
        version: pluginVersion,
      };
    }

    if (isDirectory) {
      throw new AnnaRpcError(
        "ARTIFACT_VERIFICATION_FAILED",
        `Artifact directory '${absPath}' is neither a valid plugin dir (anna-plugin.json) nor dist/portable-ready`,
        JSON_RPC_ERRORS.APP_ERROR,
      );
    }

    // Case 3: Regular local binary / bundle file
    const st = statSync(absPath);
    if (!st.isFile() || st.size <= 0) {
      throw new AnnaRpcError(
        "ARTIFACT_VERIFICATION_FAILED",
        `Artifact missing or empty: ${absPath}`,
        JSON_RPC_ERRORS.APP_ERROR,
      );
    }
    const digest = sha256FileStreaming(absPath);
    let version: string | null = null;

    // Cross-check `dist/mobile/*` -> read sibling `version.json`
    if (normAbs.includes("/dist/mobile/") || basename(absPath).toLowerCase() === "version.json") {
      const mobileVerPath =
        basename(absPath).toLowerCase() === "version.json"
          ? absPath
          : join(dirname(absPath), "version.json");
      if (existsSync(mobileVerPath)) {
        const preferOta = channelId.toLowerCase().includes("ota") || normAbs.endsWith("web-bundle.zip");
        version =
          extractVersionFromSource(
            projectRoot,
            `${mobileVerPath}#${preferOta ? "webBundleVersion" : "version"}`,
            this.annaHome,
          ) ??
          extractVersionFromSource(projectRoot, `${mobileVerPath}#version`, this.annaHome);
      }
    }

    return {
      check: {
        channel: channelId,
        path: absPath,
        sha256: digest.sha256,
        sizeBytes: digest.sizeBytes,
        verified: true,
      },
      version,
    };
  }

  private failRemainingBatchSteps(projectId: string, startIndex: number, reason: string): void {
    const batch = this.activeBatchByProject.get(projectId);
    if (!batch) return;
    for (let i = startIndex; i < batch.steps.length; i += 1) {
      const step = batch.steps[i]!;
      const cur = this.repos.releases.getById(step.releaseId);
      if (!cur || cur.status !== "packaging") continue;
      const failed = this.repos.releases.update(cur.id, {
        status: "failed",
        liveSummary: null,
        errorMessage: reason.slice(0, 2000),
      });
      if (failed) {
        this.journal.append({
          type: "release.updated",
          projectId,
          payload: { release: failed },
        });
      }
    }
    this.activeBatchByProject.delete(projectId);
  }

  private async runScriptReleaseStep(input: {
    project: ProjectRecord;
    packagingRelease: ReleaseDTO;
    selectedProfile: ReleaseProfileDTO | null;
    headCommit: string;
    effectiveChannels: string[];
    customPackageCmd: string;
    artifactPaths?: string[];
    skipPrebuiltCheck?: boolean;
  }): Promise<{ ok: true; artifacts: ReleaseArtifactCheckDTO[] } | { ok: false; release: ReleaseDTO }> {
    const {
      project,
      packagingRelease,
      selectedProfile,
      headCommit,
      effectiveChannels,
      customPackageCmd,
    } = input;
    const hasCustomArtifacts = Boolean(input.artifactPaths && input.artifactPaths.length > 0);
    const prebuiltDir = join(project.rootPath, "dist", "portable-ready");
    const portableScriptPath = join(project.rootPath, "scripts", "package-portable.ps1");
    const hasPortablePackager = existsSync(portableScriptPath);
    const hasPrebuiltDir = existsSync(prebuiltDir);
    const stepTimeoutMs =
      typeof selectedProfile?.timeoutMs === "number" &&
      Number.isFinite(selectedProfile.timeoutMs) &&
      selectedProfile.timeoutMs >= MIN_RELEASE_SCRIPT_TIMEOUT_MS &&
      selectedProfile.timeoutMs <= MAX_RELEASE_SCRIPT_TIMEOUT_MS
        ? Math.round(selectedProfile.timeoutMs)
        : DEFAULT_RELEASE_SCRIPT_TIMEOUT_MS;
    const artifacts: ReleaseArtifactCheckDTO[] = [];

    const failStep = (errorMessage: string) => {
      const failed = this.repos.releases.update(packagingRelease.id, {
        status: "failed",
        liveSummary: null,
        errorMessage: errorMessage.slice(0, 2000),
        artifacts,
      })!;
      this.journal.append({
        type: "release.updated",
        projectId: project.id,
        payload: { release: failed },
      });
      return { ok: false as const, release: failed };
    };

    const pkgEnv: Record<string, string | undefined> | undefined = packagingRelease.version
      ? {
          ...process.env,
          ANNA_RELEASE_VERSION: packagingRelease.version,
        }
      : undefined;

    try {
      if (hasCustomArtifacts || input.skipPrebuiltCheck) {
        if (customPackageCmd) {
          const pkgRes = await runHeadlessPackageCommand(customPackageCmd, project.rootPath, {
            timeoutMs: stepTimeoutMs,
            guardKey: `release:${packagingRelease.id}`,
            processRegistry: this.processRegistry,
            ...(pkgEnv ? { env: pkgEnv } : {}),
          });
          if (!pkgRes.passed) {
            return failStep(
              `Packaging command exited with code ${pkgRes.exitCode}: ${pkgRes.output.slice(-800)}`,
            );
          }
        }

        if (hasCustomArtifacts && input.artifactPaths) {
          for (const rawPath of input.artifactPaths) {
            const resolved = resolveArtifactSpec(project.rootPath, rawPath, this.annaHome);
            if (!resolved.resolvedPath || resolved.isDirectory || statSync(resolved.resolvedPath).size <= 0) {
              const badPath = resolved.expandedSpec || rawPath;
              artifacts.push({
                channel: effectiveChannels[0] ?? selectedProfile?.id ?? "default",
                path: badPath,
                verified: false,
                reason: `Artifact missing or empty: ${badPath}`,
              });
              return failStep(`Artifact verification failed: ${badPath}`);
            }
            const digest = sha256FileStreaming(resolved.resolvedPath);
            artifacts.push({
              channel: effectiveChannels[0] ?? selectedProfile?.id ?? "default",
              path: resolved.resolvedPath,
              sha256: digest.sha256,
              sizeBytes: digest.sizeBytes,
              verified: true,
            });
          }
        }
      } else {
        const wantsDesktop =
          effectiveChannels.length === 0 ||
          effectiveChannels.includes("desktop") ||
          effectiveChannels.includes("portable");
        const needsPortableCheck = wantsDesktop && (hasPortablePackager || hasPrebuiltDir);

        if (!needsPortableCheck) {
          if (customPackageCmd) {
            const pkgRes = await runHeadlessPackageCommand(customPackageCmd, project.rootPath, {
              timeoutMs: stepTimeoutMs,
              guardKey: `release:${packagingRelease.id}`,
              processRegistry: this.processRegistry,
              ...(pkgEnv ? { env: pkgEnv } : {}),
            });
            if (!pkgRes.passed) {
              return failStep(
                `Packaging command exited with code ${pkgRes.exitCode}: ${pkgRes.output.slice(-800)}`,
              );
            }
          }
        } else {
          let inspection = inspectPrebuiltPortable(prebuiltDir);
          let commitMatches = inspection.ready && isSameCommit(inspection.prebuiltCommit, headCommit);

          if (!commitMatches) {
            const autoCmd =
              customPackageCmd || (hasPortablePackager ? buildDefaultPortablePackageCommand() : "");
            if (!autoCmd) {
              const staleReason = inspection.ready
                ? `Prebuilt buildCommit (${inspection.prebuiltCommit ?? "unknown"}) does not match HEAD (${headCommit.slice(0, 8)})`
                : (inspection.reason ?? "Prebuilt portable artifacts incomplete");
              artifacts.push({
                channel: "desktop",
                path: prebuiltDir,
                verified: false,
                reason: staleReason,
              });
              return failStep(`Portable artifact verification failed: ${staleReason}`);
            }

            const pkgRes = await runHeadlessPackageCommand(autoCmd, project.rootPath, {
              timeoutMs: stepTimeoutMs,
              guardKey: `release:${packagingRelease.id}`,
              processRegistry: this.processRegistry,
              env: {
                ...process.env,
                ANNA_PREBUILT_DIR: prebuiltDir,
                ...(packagingRelease.version ? { ANNA_RELEASE_VERSION: packagingRelease.version } : {}),
              },
            });
            if (!pkgRes.passed) {
              const errReason = `Packaging command exited with code ${pkgRes.exitCode}: ${pkgRes.output.slice(-800) || "no output"}`;
              artifacts.push({
                channel: "desktop",
                path: prebuiltDir,
                verified: false,
                reason: errReason,
              });
              return failStep(errReason);
            }

            inspection = inspectPrebuiltPortable(prebuiltDir);
            commitMatches = inspection.ready && isSameCommit(inspection.prebuiltCommit, headCommit);
            if (!inspection.ready) {
              const errReason = `Portable artifact verification failed after auto-packaging: ${inspection.reason ?? "incomplete dist/portable-ready"}`;
              artifacts.push({
                channel: "desktop",
                path: prebuiltDir,
                verified: false,
                reason: errReason,
              });
              return failStep(errReason);
            }
            if (!commitMatches) {
              const errReason = `Portable buildCommit (${inspection.prebuiltCommit ?? "missing"}) still does not match HEAD (${headCommit.slice(0, 8)}) after auto-packaging`;
              artifacts.push({
                channel: "desktop",
                path: prebuiltDir,
                verified: false,
                reason: errReason,
              });
              return failStep(errReason);
            }
          }

          const exePath = join(prebuiltDir, "ANNA.exe");
          const exeDigest = sha256FileStreaming(exePath);
          artifacts.push({
            channel: selectedProfile?.id ?? "desktop",
            path: exePath,
            sha256: exeDigest.sha256,
            sizeBytes: exeDigest.sizeBytes,
            verified: true,
            reason: inspection.prebuiltCommit ? `commit=${inspection.prebuiltCommit}` : null,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return failStep(`Release packaging/verification error: ${msg}`);
    }

    return { ok: true, artifacts };
  }

  /**
   * Advances a multi-profile sequential release batch starting at `batch.currentIndex`.
   * Release V2.5 (§5.2(3)): settles each completed channel's watermark AND covered cards
   * IMMEDIATELY on step completion so a failure in step N+1 never loses step N's watermark!
   */
  private async advanceReleaseBatch(
    projectId: string,
  ): Promise<{ release: ReleaseDTO; archivedCardIds: string[]; releases: ReleaseDTO[] } | null> {
    const batch = this.activeBatchByProject.get(projectId);
    if (!batch) return null;
    const project = this.repos.projects.getById(projectId);
    if (!project) {
      this.activeBatchByProject.delete(projectId);
      return null;
    }

    const collectReleases = () =>
      batch.steps
        .map((s) => this.repos.releases.getById(s.releaseId))
        .filter((r): r is ReleaseDTO => Boolean(r));

    let lastRelease: ReleaseDTO | null = null;

    while (batch.currentIndex < batch.steps.length) {
      const idx = batch.currentIndex;
      const step = batch.steps[idx]!;
      const currentRel = this.repos.releases.getById(step.releaseId);
      if (!currentRel || currentRel.status !== "packaging") {
        batch.currentIndex += 1;
        continue;
      }

      let versionPrep: ReturnType<ReleaseService["prepareReleaseVersionBump"]>;
      try {
        versionPrep = this.prepareReleaseVersionBump({
          project,
          profile: step.profile,
          explicitVersion: batch.explicitVersion,
          fallbackVersion: currentRel.version,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const failed = this.repos.releases.update(currentRel.id, {
          status: "failed",
          liveSummary: null,
          errorMessage: msg.slice(0, 2000),
        })!;
        this.journal.append({
          type: "release.updated",
          projectId: project.id,
          payload: { release: failed },
        });
        this.failRemainingBatchSteps(
          project.id,
          idx + 1,
          `前置通道 ${step.profile.name} 版本号更新失败，已中止后续队列`,
        );
        return {
          release: failed,
          archivedCardIds: Array.from(batch.archivedCardIds),
          releases: collectReleases(),
        };
      }

      const activeRel =
        this.repos.releases.update(currentRel.id, {
          ...(versionPrep.resolvedVersion ? { version: versionPrep.resolvedVersion } : {}),
          liveSummary:
            step.resolvedMode === "agent"
              ? `${step.profile.name} · 正在启动发布 Agent…`
              : step.resolvedMode === "script"
                ? `${step.profile.name} · 正在执行后台打包校验…`
                : null,
        }) ?? currentRel;
      this.journal.append({
        type: "release.updated",
        projectId: project.id,
        payload: { release: activeRel },
      });

      if (step.resolvedMode === "agent") {
        if (!this.releaseAgentLauncher) {
          this.rollbackVersionWrite(versionPrep.versionWrite);
          const failed = this.repos.releases.update(activeRel.id, {
            status: "failed",
            liveSummary: null,
            errorMessage: "发布 Agent 执行器未挂载，无法以 Agent 模式发版",
          })!;
          this.journal.append({
            type: "release.updated",
            projectId: project.id,
            payload: { release: failed },
          });
          this.failRemainingBatchSteps(
            project.id,
            idx + 1,
            `前置通道 ${step.profile.name} 发布失败，已中止后续队列`,
          );
          return {
            release: failed,
            archivedCardIds: Array.from(batch.archivedCardIds),
            releases: collectReleases(),
          };
        }
        try {
          const stepPreview = await this.previewRelease(
            project.id,
            step.effectiveChannels,
            step.profile.id,
          );
          this.inFlightAgentReleaseByProject.set(project.id, activeRel.id);
          const launched = await this.releaseAgentLauncher({
            project,
            release: activeRel,
            profile: step.profile,
            preview: stepPreview,
            previousVersion: versionPrep.previousVersion,
            versionSourceUpdated: Boolean(versionPrep.versionWrite?.updated),
          });
          const linked = this.repos.releases.update(activeRel.id, {
            releaseAgentId: launched.subAgentId,
            liveSummary: `${step.profile.name} · 发布 Agent 执行中…`,
          })!;
          this.journal.append({
            type: "release.updated",
            projectId: project.id,
            payload: { release: linked },
          });
          return {
            release: linked,
            archivedCardIds: Array.from(batch.archivedCardIds),
            releases: collectReleases(),
          };
        } catch (err) {
          this.inFlightAgentReleaseByProject.delete(project.id);
          this.rollbackVersionWrite(versionPrep.versionWrite);
          const msg = err instanceof Error ? err.message : String(err);
          const failed = this.repos.releases.update(activeRel.id, {
            status: "failed",
            liveSummary: null,
            errorMessage: `启动发布 Agent 失败：${msg}`.slice(0, 2000),
          })!;
          this.journal.append({
            type: "release.updated",
            projectId: project.id,
            payload: { release: failed },
          });
          this.failRemainingBatchSteps(
            project.id,
            idx + 1,
            `前置通道 ${step.profile.name} 启动失败，已中止后续队列`,
          );
          return {
            release: failed,
            archivedCardIds: Array.from(batch.archivedCardIds),
            releases: collectReleases(),
          };
        }
      }

      let artifacts: ReleaseArtifactCheckDTO[] = [];
      if (step.resolvedMode === "script") {
        const scriptRes = await this.runScriptReleaseStep({
          project,
          packagingRelease: activeRel,
          selectedProfile: step.profile,
          headCommit: batch.headCommit,
          effectiveChannels: step.effectiveChannels,
          customPackageCmd: step.customPackageCmd,
          artifactPaths: batch.artifactPaths,
          skipPrebuiltCheck: batch.skipPrebuiltCheck,
        });
        if (!scriptRes.ok) {
          this.rollbackVersionWrite(versionPrep.versionWrite);
          this.failRemainingBatchSteps(
            project.id,
            idx + 1,
            `前置通道 ${step.profile.name} 发布失败，已中止后续队列`,
          );
          return {
            release: scriptRes.release,
            archivedCardIds: Array.from(batch.archivedCardIds),
            releases: collectReleases(),
          };
        }
        artifacts = scriptRes.artifacts;
      }

      const freshProject = this.repos.projects.getById(project.id) ?? project;
      const settledStep = this.settleReleaseAtomically({
        project: freshProject,
        release: activeRel,
        cardIds: batch.snapshotCardIds,
        effectiveChannels: step.effectiveChannels,
        configuredChannels: batch.configuredChannels,
        configuredProfiles: batch.effectiveProfiles,
        artifacts,
        version: versionPrep.resolvedVersion,
        channelProfile: step.profile,
        deferCardSettlement: false,
      });
      lastRelease = settledStep.release;
      for (const cid of settledStep.archivedCardIds) {
        batch.archivedCardIds.add(cid);
      }
      batch.currentIndex += 1;
    }

    const allReleases = collectReleases();
    const archivedCardIds = Array.from(batch.archivedCardIds);
    this.activeBatchByProject.delete(project.id);
    return {
      release: lastRelease ?? allReleases[allReleases.length - 1]!,
      archivedCardIds,
      releases: allReleases,
    };
  }

  public onReleaseAgentFinished(input: {
    releaseId: string;
    subAgentId: string;
    succeeded: boolean;
    summaryMd?: string | null;
    errorMessage?: string | null;
  }): { release: ReleaseDTO; archivedCardIds: string[] } | null {
    const rel = this.repos.releases.getById(input.releaseId);
    if (!rel) return null;
    if (this.inFlightAgentReleaseByProject.get(rel.projectId) === rel.id) {
      this.inFlightAgentReleaseByProject.delete(rel.projectId);
    }
    if (rel.status !== "packaging") {
      return { release: rel, archivedCardIds: [] };
    }
    const project = this.repos.projects.getById(rel.projectId);
    if (!project) return null;

    const activeBatch = this.activeBatchByProject.get(project.id);
    const isBatchStep = Boolean(
      activeBatch && activeBatch.steps[activeBatch.currentIndex]?.releaseId === rel.id,
    );

    if (!input.succeeded) {
      const failed = this.repos.releases.update(rel.id, {
        status: "failed",
        liveSummary: null,
        errorMessage: (input.errorMessage?.trim() || "发布 Agent 执行失败").slice(0, 2000),
      })!;
      this.journal.append({
        type: "release.updated",
        projectId: project.id,
        payload: { release: failed },
      });
      if (isBatchStep && activeBatch) {
        this.failRemainingBatchSteps(
          project.id,
          activeBatch.currentIndex + 1,
          `前置通道 ${rel.profileName || rel.code} 发布失败，已中止后续队列`,
        );
      }
      return { release: failed, archivedCardIds: [] };
    }

    const configuredChannels = resolveProjectReleaseChannels(project);
    const effectiveProfiles = resolveEffectiveProjectReleaseProfiles(project, this.repos.releaseChannels);
    const trimmedSummary = input.summaryMd?.trim() || rel.summaryMd || null;

    if (isBatchStep && activeBatch) {
      const step = activeBatch.steps[activeBatch.currentIndex]!;
      const hasMoreSteps = activeBatch.currentIndex + 1 < activeBatch.steps.length;
      const settled = this.settleReleaseAtomically({
        project,
        release: rel,
        cardIds: activeBatch.snapshotCardIds,
        effectiveChannels: step.effectiveChannels,
        configuredChannels,
        configuredProfiles: effectiveProfiles,
        artifacts: rel.artifacts,
        summaryMd: trimmedSummary,
        channelProfile: step.profile,
        deferCardSettlement: false,
      });
      for (const cid of settled.archivedCardIds) {
        activeBatch.archivedCardIds.add(cid);
      }
      activeBatch.currentIndex += 1;
      if (hasMoreSteps) {
        void this.advanceReleaseBatch(project.id).catch(() => {});
        return settled;
      }
      this.activeBatchByProject.delete(project.id);
      return settled;
    }

    return this.settleReleaseAtomically({
      project,
      release: rel,
      cardIds: rel.cardIds,
      effectiveChannels: rel.channels,
      configuredChannels,
      configuredProfiles: effectiveProfiles,
      artifacts: rel.artifacts,
      summaryMd: trimmedSummary,
    });
  }

  public async confirmRelease(input: {
    projectId: string;
    channels?: string[];
    profileId?: string;
    profileIds?: string[];
    version?: string;
    summaryMd?: string;
    packageCmd?: string;
    artifactPaths?: string[];
    skipPrebuiltCheck?: boolean;
    /** Orchestration V2: Script release dispatch mode (`true` = always background async, `"auto"` = async whenever a package command runs [MCP default], `false`/omitted = synchronous). */
    asyncScript?: boolean | "auto";
    /**
     * Optional atomic hook invoked ONLY after all pre-flight checks succeed and immediately before
     * allocating the `R-xxx` release row (used to consume single-use formal approval tokens safely).
     */
    onBeforeCommit?: () => void;
  }): Promise<{
    release: ReleaseDTO;
    archivedCardIds: string[];
    releases?: ReleaseDTO[];
    asyncDispatched?: boolean;
  }> {
    const confirmStartMs = performance.now();
    const project = this.getProjectOrThrow(input.projectId);
    if (
      this.inFlightProjectIds.has(project.id) ||
      this.inFlightAgentReleaseByProject.has(project.id) ||
      this.inFlightScriptReleaseByProject.has(project.id) ||
      this.activeBatchByProject.has(project.id)
    ) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Project ${project.name} already has a release packaging in progress`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const dedupProfileIds = Array.from(
      new Set((input.profileIds ?? []).map((id) => id.trim()).filter(Boolean)),
    );

    // Multi-channel sequential batch path (`profileIds.length > 1`)
    if (dedupProfileIds.length > 1) {
      this.inFlightProjectIds.add(project.id);
      try {
        const effectiveProfiles = resolveEffectiveProjectReleaseProfiles(project, this.repos.releaseChannels);
        const resolvedProfiles = dedupProfileIds.map((pid) => {
          const { selectedProfile } = this.resolveSelectedProfile(project, pid, { defaultMode: "script" });
          if (!selectedProfile) {
            throw new AnnaRpcError(
              "NOT_FOUND",
              `Release profile "${pid}" not found on project ${project.name}`,
              JSON_RPC_ERRORS.NOT_FOUND,
            );
          }
          return selectedProfile;
        });

        const basePreview = await this.previewRelease(
          input.projectId,
          input.channels,
          resolvedProfiles[0]!.id,
        );
        if (!basePreview.headCommit) {
          throw new AnnaRpcError(
            "INVALID_PARAMS",
            `Project ${project.name} has no valid Git HEAD commit to anchor a release`,
            JSON_RPC_ERRORS.INVALID_PARAMS,
          );
        }

        // Snapshot all pending cards reachable from HEAD across ALL selected channels
        const allPending = this.repos.taskCards
          .listMergedUnreleased(project.id)
          .filter(
            (c) =>
              !c.mergedCommit ||
              this.topology.isAncestor(project.rootPath, c.mergedCommit, basePreview.headCommit!),
          );
        const snapshotCardIds = allPending.map((c) => c.id);

        const hasCustomArtifacts = Boolean(input.artifactPaths && input.artifactPaths.length > 0);
        const hasPortablePackager = existsSync(join(project.rootPath, "scripts", "package-portable.ps1"));
        const hasPrebuiltDir = existsSync(join(project.rootPath, "dist", "portable-ready"));

        const steps: Array<{
          releaseId: string;
          profile: ReleaseProfileDTO;
          effectiveChannels: string[];
          resolvedMode: ReleaseProfileMode;
          customPackageCmd: string;
        }> = [];

        input.onBeforeCommit?.();

        for (let i = 0; i < resolvedProfiles.length; i += 1) {
          const prof = resolvedProfiles[i]!;
          const isPrev = isPreviewReleaseProfile(prof);
          const customPackageCmd = (input.packageCmd?.trim() || prof.packageCmd?.trim() || "").trim();
          const resolvedMode: ReleaseProfileMode =
            hasCustomArtifacts || input.skipPrebuiltCheck
              ? "script"
              : prof.mode
                ? prof.mode
                : hasPortablePackager || Boolean(customPackageCmd) || hasPrebuiltDir
                  ? "script"
                  : "milestone";
          const effectiveChannels = [prof.id];
          const stepVersionState = this.resolveChannelVersionState(
            project,
            prof,
            prof.version ?? null,
            input.version,
          );
          const stepVersion =
            stepVersionState.versionPolicy.bump === "none"
              ? (input.version?.trim() ||
                  extractVersionFromSource(project.rootPath, prof.versionSource, this.annaHome) ||
                  prof.version ||
                  null)
              : (stepVersionState.nextVersion ?? stepVersionState.currentVersion);

          const { seq, code } = this.repos.projects.allocateReleaseSeq(project.id);
          const created = this.repos.releases.create({
            projectId: project.id,
            seq,
            code,
            status: "packaging",
            profileId: prof.id,
            profileName: prof.name,
            profileMode: resolvedMode,
            profileKind: prof.kind ?? (isPrev ? "preview" : null),
            settlesCards: !isPrev,
            version: stepVersion,
            settlementKind: "build",
            liveSummary: i === 0 ? `${prof.name} · 准备发布…` : `${prof.name} · 排队等待发布…`,
            targetCommit: basePreview.headCommit,
            prevReleaseCommit: prof.lastReleaseCommit ?? basePreview.lastReleaseCommit,
            channels: effectiveChannels,
            cardIds: snapshotCardIds,
            untrackedCommits: basePreview.untrackedCommits,
            summaryMd: input.summaryMd?.trim() || null,
          });
          this.journal.append({
            type: "release.created",
            projectId: project.id,
            payload: { release: created },
          });
          steps.push({
            releaseId: created.id,
            profile: prof,
            effectiveChannels,
            resolvedMode,
            customPackageCmd,
          });
        }

        this.activeBatchByProject.set(project.id, {
          projectId: project.id,
          headCommit: basePreview.headCommit,
          snapshotCardIds,
          configuredChannels: basePreview.configuredChannels,
          effectiveProfiles,
          steps,
          currentIndex: 0,
          archivedCardIds: new Set<string>(),
          explicitVersion: input.version,
          summaryMd: input.summaryMd,
          packageCmd: input.packageCmd,
          artifactPaths: input.artifactPaths,
          skipPrebuiltCheck: input.skipPrebuiltCheck,
        });

        const batchRes = await this.advanceReleaseBatch(project.id);
        return (
          batchRes ?? {
            release: this.repos.releases.getById(steps[0]!.releaseId)!,
            archivedCardIds: [],
            releases: steps
              .map((s) => this.repos.releases.getById(s.releaseId))
              .filter((r): r is ReleaseDTO => Boolean(r)),
          }
        );
      } finally {
        this.inFlightProjectIds.delete(project.id);
      }
    }

    const singleProfileId = dedupProfileIds[0] ?? input.profileId;

    this.inFlightProjectIds.add(project.id);
    try {
      const { effectiveProfiles, selectedProfile } = this.resolveSelectedProfile(
        project,
        singleProfileId,
        { defaultMode: "script" },
      );
      const preview = await this.previewRelease(
        input.projectId,
        input.channels,
        selectedProfile?.id,
      );
      if (!preview.headCommit) {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          `Project ${project.name} has no valid Git HEAD commit to anchor a release`,
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
      const isPreviewProfile = isPreviewReleaseProfile(selectedProfile);
      const profileUnsynced = Boolean(
        selectedProfile &&
          preview.headCommit &&
          !commitsMatch(selectedProfile.lastReleaseCommit, preview.headCommit),
      );
      if (
        preview.cards.length === 0 &&
        preview.untrackedCommits.length === 0 &&
        !profileUnsynced &&
        !isPreviewProfile
      ) {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          `Project ${project.name} has no pending merged_unreleased cards or untracked commits to release`,
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }

      const effectiveChannels = selectedProfile
        ? [selectedProfile.id]
        : preview.configuredChannels.length === 0
          ? []
          : input.channels && input.channels.length > 0
            ? Array.from(new Set(input.channels.map((c) => c.trim().toLowerCase()).filter(Boolean)))
            : preview.inferredChannels.length > 0
              ? preview.inferredChannels
              : preview.configuredChannels;

      const customPackageCmd = (input.packageCmd?.trim() || selectedProfile?.packageCmd?.trim() || "").trim();
      const hasCustomArtifacts = Boolean(input.artifactPaths && input.artifactPaths.length > 0);
      const prebuiltDir = join(project.rootPath, "dist", "portable-ready");
      const portableScriptPath = join(project.rootPath, "scripts", "package-portable.ps1");
      const hasPortablePackager = existsSync(portableScriptPath);
      const hasPrebuiltDir = existsSync(prebuiltDir);

      const resolvedMode: ReleaseProfileMode =
        hasCustomArtifacts || input.skipPrebuiltCheck
          ? "script"
          : selectedProfile
            ? selectedProfile.mode
            : hasPortablePackager || Boolean(customPackageCmd) || hasPrebuiltDir
              ? "script"
              : "milestone";

      if (resolvedMode === "record") {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          `Channel '${selectedProfile?.id ?? "record"}' uses 'record' mode (external/remote build). Use release.record / anna_manage_release(action="record") with verified artifact evidence instead of confirm.`,
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }

      const versionPrep = this.prepareReleaseVersionBump({
        project,
        profile: selectedProfile,
        explicitVersion: input.version,
        fallbackVersion: preview.currentVersion,
      });
      const resolvedVersion = versionPrep.resolvedVersion;

      try {
        input.onBeforeCommit?.();
      } catch (err) {
        this.rollbackVersionWrite(versionPrep.versionWrite);
        throw err;
      }

      const { seq, code } = this.repos.projects.allocateReleaseSeq(project.id);
      const packagingRelease = this.repos.releases.create({
        projectId: project.id,
        seq,
        code,
        status: "packaging",
        profileId: selectedProfile?.id ?? (resolvedMode === "milestone" ? "default" : null),
        profileName: selectedProfile?.name ?? (resolvedMode === "milestone" ? "里程碑归档" : null),
        profileMode: resolvedMode,
        profileKind: selectedProfile?.kind ?? (isPreviewProfile ? "preview" : null),
        settlesCards: !isPreviewProfile,
        version: resolvedVersion,
        settlementKind: "build",
        liveSummary:
          resolvedMode === "agent"
            ? "正在启动发布 Agent…"
            : resolvedMode === "script"
              ? "正在执行后台打包校验…"
              : null,
        targetCommit: preview.headCommit,
        prevReleaseCommit: preview.lastReleaseCommit,
        channels: effectiveChannels,
        cardIds: preview.cards.map((c) => c.id),
        untrackedCommits: preview.untrackedCommits,
        summaryMd: input.summaryMd?.trim() || null,
      });
      this.journal.append({
        type: "release.created",
        projectId: project.id,
        payload: { release: packagingRelease },
      });

      const failRelease = (errorMessage: string, artifacts: ReleaseArtifactCheckDTO[] = []) => {
        const failed = this.repos.releases.update(packagingRelease.id, {
          status: "failed",
          liveSummary: null,
          errorMessage: errorMessage.slice(0, 2000),
          artifacts,
        })!;
        this.journal.append({
          type: "release.updated",
          projectId: project.id,
          payload: { release: failed },
        });
        return failed;
      };

      // Mode 1: Agent-driven release (`mode === "agent"`)
      if (resolvedMode === "agent" && selectedProfile) {
        if (!this.releaseAgentLauncher) {
          this.rollbackVersionWrite(versionPrep.versionWrite);
          const failed = failRelease("发布 Agent 执行器未挂载，无法以 Agent 模式发版");
          return { release: failed, archivedCardIds: [] };
        }
        try {
          this.inFlightAgentReleaseByProject.set(project.id, packagingRelease.id);
          const launched = await this.releaseAgentLauncher({
            project,
            release: packagingRelease,
            profile: selectedProfile,
            preview,
            previousVersion: versionPrep.previousVersion,
            versionSourceUpdated: Boolean(versionPrep.versionWrite?.updated),
          });
          const linked = this.repos.releases.update(packagingRelease.id, {
            releaseAgentId: launched.subAgentId,
            liveSummary: `${selectedProfile.name} · 发布 Agent 执行中…`,
          })!;
          this.journal.append({
            type: "release.updated",
            projectId: project.id,
            payload: { release: linked },
          });
          return { release: linked, archivedCardIds: [] };
        } catch (err) {
          this.inFlightAgentReleaseByProject.delete(project.id);
          this.rollbackVersionWrite(versionPrep.versionWrite);
          const msg = err instanceof Error ? err.message : String(err);
          const failed = failRelease(`启动发布 Agent 失败：${msg}`);
          return { release: failed, archivedCardIds: [] };
        }
      }

      // Mode 2: Pure Milestone Archive (`mode === "milestone"`)
      if (resolvedMode === "milestone") {
        return this.settleReleaseAtomically({
          project,
          release: packagingRelease,
          cardIds: preview.cards.map((c) => c.id),
          effectiveChannels,
          configuredChannels: preview.configuredChannels,
          configuredProfiles: effectiveProfiles,
          artifacts: [],
          version: resolvedVersion,
          channelProfile: selectedProfile,
        });
      }

      // Mode 3: Headless Script Packaging & Objective Artifact Verification (`mode === "script"`)
      const wantsDesktop =
        effectiveChannels.length === 0 ||
        effectiveChannels.includes("desktop") ||
        effectiveChannels.includes("portable");
      const needsPortableCheck = wantsDesktop && (hasPortablePackager || hasPrebuiltDir);
      let willRunPackageCommand = false;
      if (hasCustomArtifacts || input.skipPrebuiltCheck || !needsPortableCheck) {
        willRunPackageCommand = Boolean(customPackageCmd);
      } else {
        const preCheck = inspectPrebuiltPortable(prebuiltDir);
        const alreadyFresh = preCheck.ready && isSameCommit(preCheck.prebuiltCommit, preview.headCommit);
        const autoCmd = customPackageCmd || (hasPortablePackager ? buildDefaultPortablePackageCommand() : "");
        willRunPackageCommand = !alreadyFresh && Boolean(autoCmd);
      }

      const dispatchAsyncScript =
        input.asyncScript === true || (input.asyncScript === "auto" && willRunPackageCommand);

      if (dispatchAsyncScript) {
        const cardIdsSnapshot = preview.cards.map((c) => c.id);
        const configuredChannelsSnapshot = [...preview.configuredChannels];
        const effectiveProfilesSnapshot = [...effectiveProfiles];
        const headCommitSnapshot = preview.headCommit;
        const artifactPathsSnapshot = input.artifactPaths ? [...input.artifactPaths] : undefined;
        const skipPrebuiltSnapshot = input.skipPrebuiltCheck;

        const runningHandle = this.repos.releases.update(packagingRelease.id, {
          liveSummary: `${selectedProfile?.name ?? "脚本打包"} · 后台非阻塞执行中…`,
        })!;
        this.journal.append({
          type: "release.updated",
          projectId: project.id,
          payload: { release: runningHandle },
        });
        this.inFlightScriptReleaseByProject.set(project.id, runningHandle.id);

        const bgJob = (async (): Promise<ReleaseDTO | null> => {
          try {
            const scriptRes = await this.runScriptReleaseStep({
              project,
              packagingRelease: runningHandle,
              selectedProfile,
              headCommit: headCommitSnapshot,
              effectiveChannels,
              customPackageCmd,
              artifactPaths: artifactPathsSnapshot,
              skipPrebuiltCheck: skipPrebuiltSnapshot,
            });
            if (!scriptRes.ok) {
              this.rollbackVersionWrite(versionPrep.versionWrite);
              return scriptRes.release;
            }
            const freshProject = this.repos.projects.getById(project.id) ?? project;
            const settled = this.settleReleaseAtomically({
              project: freshProject,
              release: runningHandle,
              cardIds: cardIdsSnapshot,
              effectiveChannels,
              configuredChannels: configuredChannelsSnapshot,
              configuredProfiles: effectiveProfilesSnapshot,
              artifacts: scriptRes.artifacts,
              version: resolvedVersion,
              channelProfile: selectedProfile,
            });
            // Broadcast structured completion notice with verified artifact paths & SHA-256 digests
            const artifactLines = settled.release.artifacts.map(
              (a) => `- \`${a.path}\`${a.sha256 ? ` (SHA-256: \`${a.sha256}\`)` : ""}`,
            );
            const seq = this.journal.getLatestSeqId() + 1;
            const msg = this.repos.messages.create({
              seqId: seq,
              channel: "anna",
              projectId: project.id,
              senderKind: "system",
              senderName: `RELEASE · ${project.name}`,
              subtag: "release_settled",
              tone: "green",
              contentMd: [
                `**${settled.release.code}**（${selectedProfile?.name ?? effectiveChannels.join(", ")}）后台脚本打包已完成并核销。`,
                ...(artifactLines.length > 0 ? ["产物清单：", ...artifactLines] : []),
              ].join("\n"),
              meta: {
                releaseId: settled.release.id,
                releaseCode: settled.release.code,
                artifacts: settled.release.artifacts,
              },
            });
            const ev = this.journal.append({
              type: "chat.message",
              projectId: project.id,
              payload: { message: msg },
            });
            this.sqlite.db.query("UPDATE messages SET seq_id = ? WHERE id = ?").run(ev.seqId, msg.id);
            return settled.release;
          } catch (err) {
            this.rollbackVersionWrite(versionPrep.versionWrite);
            const msg = err instanceof Error ? err.message : String(err);
            try {
              return failRelease(`后台脚本打包异常：${msg}`);
            } catch {
              return null;
            }
          } finally {
            if (this.inFlightScriptReleaseByProject.get(project.id) === runningHandle.id) {
              this.inFlightScriptReleaseByProject.delete(project.id);
            }
            this.backgroundScriptJobs.delete(runningHandle.id);
          }
        })();
        this.backgroundScriptJobs.set(runningHandle.id, bgJob);

        recordOrchV2Probe(
          {
            event: "script_release_dispatched",
            script_release_mcp_ms: Math.max(0.01, performance.now() - confirmStartMs),
            async_mode: 1,
          },
          { enabled: this.probeEnabled },
        );

        return { release: runningHandle, archivedCardIds: [], asyncDispatched: true };
      }

      const scriptRes = await this.runScriptReleaseStep({
        project,
        packagingRelease,
        selectedProfile,
        headCommit: preview.headCommit,
        effectiveChannels,
        customPackageCmd,
        artifactPaths: input.artifactPaths,
        skipPrebuiltCheck: input.skipPrebuiltCheck,
      });
      if (!scriptRes.ok) {
        this.rollbackVersionWrite(versionPrep.versionWrite);
        return { release: scriptRes.release, archivedCardIds: [] };
      }

      const settledSync = this.settleReleaseAtomically({
        project,
        release: packagingRelease,
        cardIds: preview.cards.map((c) => c.id),
        effectiveChannels,
        configuredChannels: preview.configuredChannels,
        configuredProfiles: effectiveProfiles,
        artifacts: scriptRes.artifacts,
        version: resolvedVersion,
        channelProfile: selectedProfile,
      });
      recordOrchV2Probe(
        {
          event: "script_release_dispatched",
          script_release_mcp_ms: Math.max(0.01, performance.now() - confirmStartMs),
          async_mode: 0,
        },
        { enabled: this.probeEnabled },
      );
      return settledSync;
    } finally {
      this.inFlightProjectIds.delete(project.id);
    }
  }
}
