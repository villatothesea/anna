import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type {
  BuildMetaDTO,
  PortableUpgradeApplyMode,
  PortableUpgradeMode,
  PortableUpgradeRequestMode,
  SystemUpdateStatusDTO,
} from "@anna/shared";
import { AnnaRpcError, JSON_RPC_ERRORS, resolvePortableUpgradeApplyMode } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import { execGit } from "../worktree/git.ts";

export const REQUIRED_PORTABLE_FILES = [
  "ANNA.exe",
  "nsh/annad.js",
  "nsh/bundle.nshc",
  "nsh/app.json",
  "nsh/capabilities.json",
  "nsh/build-meta.json",
] as const;

export interface PrebuiltInspection {
  ready: boolean;
  prebuiltDir: string;
  prebuiltCommit: string | null;
  prebuiltAt: string | null;
  daemonHash?: string | null;
  uiHash?: string | null;
  missingFiles: string[];
  reason: string | null;
}

export type UpgradeSpawnExecutor = (input: {
  scriptPath: string;
  sourceRepoPath: string;
  installDir: string;
  prebuiltDir: string;
}) => void;

export interface UpdateServiceOptions {
  journal: EventJournal;
  /** Optional explicit path to build-meta.json (tests override this instead of env / execPath). */
  buildMetaPath?: string | null;
  /** Optional explicit path to staged prebuilt directory (overrides ANNA_PREBUILT_DIR & default dist/portable-ready). */
  prebuiltDir?: string | null;
  /** Optional override for detached upgrade spawning (used by unit tests). */
  spawnUpgrade?: UpgradeSpawnExecutor;
  /** Returns the current count of active turns (used to defer `full_stack` upgrades until idle). */
  getActiveTurnCount?: () => number;
  /** Optional hook toggled while a `when_idle` upgrade is waiting for active turns to drain. */
  onDrainBarrierChanged?: (active: boolean) => void;
}

export interface TriggerUpdateResult {
  started: boolean;
  queuedUntilIdle?: boolean;
  activeTurnCount?: number;
  upgradeMode?: PortableUpgradeMode;
  scriptPath?: string;
  prebuiltDir?: string;
  reason?: string;
}

interface QueuedUpgradePlan {
  scriptPath: string;
  sourceRepoPath: string;
  installDir: string;
  prebuiltDir: string;
  upgradeMode: PortableUpgradeMode;
}

const UNSUPPORTED_STATUS: SystemUpdateStatusDTO = {
  supported: false,
  available: false,
  updating: false,
  currentCommit: null,
  latestCommit: null,
  latestSubject: null,
  sourceRepoPath: null,
  installDir: null,
  prebuiltReady: false,
  prebuiltDir: null,
  prebuiltCommit: null,
  prebuiltAt: null,
  repoHeadCommit: null,
};

/**
 * Deterministic SHA-256 over a sorted list of relative POSIX file paths inside `baseDir`:
 * `SHA256( path + "\0" + SHA256(fileBytes) + "\n" )` -> `"sha256:<64-hex>"`.
 * Matches `Get-ArtifactSetSha256` in `scripts/package-portable.ps1` & `upgrade-portable.ps1`.
 */
export function computeArtifactSetHash(baseDir: string, relativePaths: readonly string[]): string | null {
  const uniqueSorted = [...new Set(relativePaths.map((p) => p.replace(/\\/g, "/")))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (uniqueSorted.length === 0) return null;
  const outer = createHash("sha256");
  let included = 0;
  for (const rel of uniqueSorted) {
    const full = join(baseDir, ...rel.split("/"));
    try {
      if (!existsSync(full) || !statSync(full).isFile()) continue;
      const fileHash = createHash("sha256").update(readFileSync(full)).digest("hex");
      outer.update(`${rel}\0${fileHash}\n`, "utf8");
      included += 1;
    } catch {
      // ignore unreadable entry
    }
  }
  return included > 0 ? `sha256:${outer.digest("hex")}` : null;
}

function collectFilesRecursive(baseDir: string, relDir: string, out: string[]): void {
  const absDir = join(baseDir, ...relDir.split("/"));
  if (!existsSync(absDir)) return;
  try {
    if (!statSync(absDir).isDirectory()) return;
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const childRel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        collectFilesRecursive(baseDir, childRel, out);
      } else if (entry.isFile()) {
        out.push(childRel);
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Computes the deterministic `daemonHash` covering `nsh/annad.js`, all lazy ESM chunks
 * `nsh/annad-*.js`, and `nsh/bun.exe` (when present).
 */
export function computeDaemonArtifactHash(baseDir: string): string | null {
  const nshDir = join(baseDir, "nsh");
  if (!existsSync(nshDir)) return null;
  const relFiles: string[] = [];
  try {
    for (const entry of readdirSync(nshDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (
        name === "annad.js" ||
        (name.startsWith("annad-") && name.endsWith(".js")) ||
        name === "bun.exe"
      ) {
        relFiles.push(`nsh/${name}`);
      }
    }
  } catch {
    return null;
  }
  return computeArtifactSetHash(baseDir, relFiles);
}

/**
 * Computes the deterministic `uiHash` covering `ANNA.exe`, `nsh/bundle.nshc`, `nsh/app.json`,
 * `nsh/capabilities.json`, `nsh/icon.ico`, `nsh/assets/**`, and `dist/mobile/**`.
 */
export function computeUiArtifactHash(baseDir: string): string | null {
  const relFiles: string[] = [
    "ANNA.exe",
    "nsh/bundle.nshc",
    "nsh/app.json",
    "nsh/capabilities.json",
    "nsh/icon.ico",
  ];
  collectFilesRecursive(baseDir, "nsh/assets", relFiles);
  collectFilesRecursive(baseDir, "dist/mobile", relFiles);
  return computeArtifactSetHash(baseDir, relFiles);
}

/**
 * Determines whether upgrading from `installedDir` to `prebuiltDir` can perform a zero-downtime
 * UI-only hot swap (`"ui_only"`) or requires a daemon restart (`"full_stack"`).
 * Falls back to on-disk SHA-256 computation when an older installed `build-meta.json` lacks `daemonHash`.
 */
export function resolvePortableUpgradeMode(
  installedDir: string,
  prebuiltDir: string,
  installedMeta?: Partial<BuildMetaDTO> | null,
  prebuiltMeta?: { daemonHash?: string | null } | null,
): PortableUpgradeMode {
  const instHash =
    typeof installedMeta?.daemonHash === "string" && installedMeta.daemonHash.trim().length > 0
      ? installedMeta.daemonHash.trim().toLowerCase()
      : computeDaemonArtifactHash(installedDir)?.toLowerCase() ?? null;
  const preHash =
    typeof prebuiltMeta?.daemonHash === "string" && prebuiltMeta.daemonHash.trim().length > 0
      ? prebuiltMeta.daemonHash.trim().toLowerCase()
      : computeDaemonArtifactHash(prebuiltDir)?.toLowerCase() ?? null;
  if (instHash && preHash && instHash === preHash) {
    return "ui_only";
  }
  return "full_stack";
}

export function isSameCommit(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = (a ?? "").trim().toLowerCase();
  const right = (b ?? "").trim().toLowerCase();
  if (!left || !right) return false;
  return left === right || left.startsWith(right) || right.startsWith(left);
}

/**
 * Inspects a staged portable release directory (e.g. `<SourceRepo>/dist/portable-ready`)
 * and verifies that all 6 required core files exist (non-empty) and `nsh/build-meta.json`
 * is valid JSON with a non-empty `buildCommit`.
 */
export function inspectPrebuiltPortable(prebuiltDir: string): PrebuiltInspection {
  const resolvedDir = resolve(prebuiltDir);
  try {
    if (!existsSync(resolvedDir) || !statSync(resolvedDir).isDirectory()) {
      return {
        ready: false,
        prebuiltDir: resolvedDir,
        prebuiltCommit: null,
        prebuiltAt: null,
        missingFiles: [...REQUIRED_PORTABLE_FILES],
        reason: `Prebuilt directory not found: ${resolvedDir}`,
      };
    }
  } catch {
    return {
      ready: false,
      prebuiltDir: resolvedDir,
      prebuiltCommit: null,
      prebuiltAt: null,
      missingFiles: [...REQUIRED_PORTABLE_FILES],
      reason: `Prebuilt directory is not accessible: ${resolvedDir}`,
    };
  }

  const missingFiles: string[] = [];
  for (const relPath of REQUIRED_PORTABLE_FILES) {
    const fullPath = join(resolvedDir, ...relPath.split("/"));
    try {
      if (!existsSync(fullPath)) {
        missingFiles.push(relPath);
        continue;
      }
      const st = statSync(fullPath);
      if (!st.isFile() || st.size <= 0) {
        missingFiles.push(relPath);
      }
    } catch {
      missingFiles.push(relPath);
    }
  }

  if (missingFiles.length > 0) {
    return {
      ready: false,
      prebuiltDir: resolvedDir,
      prebuiltCommit: null,
      prebuiltAt: null,
      missingFiles,
      reason: `Missing or empty required prebuilt artifact(s): ${missingFiles.join(", ")}`,
    };
  }

  const metaPath = join(resolvedDir, "nsh", "build-meta.json");
  try {
    const raw = JSON.parse(readFileSync(metaPath, "utf8")) as Partial<BuildMetaDTO>;
    const commit = typeof raw?.buildCommit === "string" ? raw.buildCommit.trim() : "";
    if (!commit) {
      return {
        ready: false,
        prebuiltDir: resolvedDir,
        prebuiltCommit: null,
        prebuiltAt: null,
        missingFiles: [],
        reason: "Prebuilt nsh/build-meta.json is missing a valid buildCommit field.",
      };
    }
    const builtAt = typeof raw.builtAt === "string" && raw.builtAt.trim().length > 0 ? raw.builtAt.trim() : null;
    const daemonHash =
      typeof raw.daemonHash === "string" && raw.daemonHash.trim().length > 0
        ? raw.daemonHash.trim()
        : null;
    const uiHash =
      typeof raw.uiHash === "string" && raw.uiHash.trim().length > 0 ? raw.uiHash.trim() : null;
    return {
      ready: true,
      prebuiltDir: resolvedDir,
      prebuiltCommit: commit,
      prebuiltAt: builtAt,
      daemonHash,
      uiHash,
      missingFiles: [],
      reason: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ready: false,
      prebuiltDir: resolvedDir,
      prebuiltCommit: null,
      prebuiltAt: null,
      missingFiles: [],
      reason: `Prebuilt nsh/build-meta.json is not valid JSON: ${msg}`,
    };
  }
}

/**
 * Spawns `scripts/upgrade-portable.ps1` completely detached from the current process tree
 * (NOT registered in Win32 JobObject / ProcessTreeRegistry) via PowerShell `Start-Process`,
 * passing paths strictly via environment variables to avoid shell escaping/injection issues.
 */
function defaultDetachedUpgradeSpawner(input: {
  scriptPath: string;
  sourceRepoPath: string;
  installDir: string;
  prebuiltDir: string;
}): void {
  if (process.platform === "win32") {
    const launcher = [
      "$argsList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',",
      "  '-File', $env:ANNA_UPGRADE_SCRIPT,",
      "  '-SourceRepo', $env:ANNA_UPGRADE_SOURCE,",
      "  '-InstallDir', $env:ANNA_UPGRADE_INSTALL,",
      "  '-PrebuiltDir', $env:ANNA_UPGRADE_PREBUILT);",
      "Start-Process -FilePath 'powershell.exe' -ArgumentList $argsList -WindowStyle Hidden",
    ].join(" ");
    const proc = Bun.spawn(
      ["powershell.exe", "-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", launcher],
      {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
        env: {
          ...process.env,
          ANNA_UPGRADE_SCRIPT: input.scriptPath,
          ANNA_UPGRADE_SOURCE: input.sourceRepoPath,
          ANNA_UPGRADE_INSTALL: input.installDir,
          ANNA_UPGRADE_PREBUILT: input.prebuiltDir,
        },
      },
    );
    proc.unref();
    return;
  }

  const proc = Bun.spawn(
    [
      "pwsh",
      "-NoProfile",
      "-File",
      input.scriptPath,
      "-SourceRepo",
      input.sourceRepoPath,
      "-InstallDir",
      input.installDir,
      "-PrebuiltDir",
      input.prebuiltDir,
    ],
    {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    },
  );
  proc.unref();
}

export class UpdateService {
  private readonly journal: EventJournal;
  private readonly explicitBuildMetaPath: string | null | undefined;
  private readonly explicitPrebuiltDir: string | null | undefined;
  private readonly spawnUpgrade: UpgradeSpawnExecutor;
  private readonly getActiveTurnCount: () => number;
  private readonly onDrainBarrierChanged?: (active: boolean) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastBroadcastCommit: string | null = null;
  private updating = false;
  private updatingStartedAt = 0;
  private statusEpoch = 0;
  private queuedUpgrade: QueuedUpgradePlan | null = null;
  private inFlight: Promise<SystemUpdateStatusDTO> | null = null;
  private stopped = false;

  constructor(options: UpdateServiceOptions) {
    this.journal = options.journal;
    this.explicitBuildMetaPath = options.buildMetaPath;
    this.explicitPrebuiltDir = options.prebuiltDir;
    this.spawnUpgrade = options.spawnUpgrade ?? defaultDetachedUpgradeSpawner;
    this.getActiveTurnCount = options.getActiveTurnCount ?? (() => 0);
    this.onDrainBarrierChanged = options.onDrainBarrierChanged;
  }

  /**
   * Resolves `build-meta.json` in portable installations:
   * 1. Explicit option (unit tests)
   * 2. `ANNA_BUILD_META` environment variable
   * 3. Sibling `build-meta.json` next to `process.argv[1]` (e.g. `nsh/annad.js`) or `process.execPath`
   */
  public resolveBuildMetaPath(): string | null {
    if (this.explicitBuildMetaPath !== undefined) {
      return this.explicitBuildMetaPath && existsSync(this.explicitBuildMetaPath)
        ? this.explicitBuildMetaPath
        : null;
    }

    const fromEnv = process.env.ANNA_BUILD_META?.trim();
    if (fromEnv && existsSync(fromEnv)) {
      return resolve(fromEnv);
    }

    // When launched as `bun run <installDir>/nsh/annad.js`, check next to the script first
    const scriptArg = process.argv[1]?.trim();
    if (scriptArg) {
      const scriptDir = dirname(resolve(scriptArg));
      const nextToScript = join(scriptDir, "build-meta.json");
      if (existsSync(nextToScript)) return nextToScript;
      const parentOfScript = resolve(scriptDir, "..", "build-meta.json");
      if (existsSync(parentOfScript)) return parentOfScript;
    }

    const execDir = dirname(process.execPath);
    const direct = join(execDir, "build-meta.json");
    if (existsSync(direct)) return direct;

    const parent = join(execDir, "..", "build-meta.json");
    if (existsSync(parent)) return resolve(parent);

    return null;
  }

  public readBuildMeta(): BuildMetaDTO | null {
    const metaPath = this.resolveBuildMetaPath();
    if (!metaPath) return null;
    try {
      const raw = JSON.parse(readFileSync(metaPath, "utf8")) as Partial<BuildMetaDTO>;
      if (
        typeof raw.buildCommit === "string" &&
        raw.buildCommit.trim().length > 0 &&
        typeof raw.sourceRepoPath === "string" &&
        raw.sourceRepoPath.trim().length > 0 &&
        typeof raw.installDir === "string" &&
        raw.installDir.trim().length > 0
      ) {
        return {
          buildCommit: raw.buildCommit.trim(),
          builtAt: typeof raw.builtAt === "string" ? raw.builtAt : "",
          sourceRepoPath: resolve(raw.sourceRepoPath.trim()),
          installDir: resolve(raw.installDir.trim()),
          ...(typeof raw.daemonHash === "string" && raw.daemonHash.trim().length > 0
            ? { daemonHash: raw.daemonHash.trim() }
            : {}),
          ...(typeof raw.uiHash === "string" && raw.uiHash.trim().length > 0
            ? { uiHash: raw.uiHash.trim() }
            : {}),
        };
      }
    } catch {
      // Malformed build-meta.json → gracefully behave as non-portable dev mode
    }
    return null;
  }

  /**
   * Resolves the staged prebuilt release directory:
   * 1. Explicit option (`options.prebuiltDir`)
   * 2. `ANNA_PREBUILT_DIR` environment variable
   * 3. Default `<sourceRepoPath>/dist/portable-ready`
   */
  public resolvePrebuiltDir(meta: BuildMetaDTO): string {
    if (this.explicitPrebuiltDir !== undefined && this.explicitPrebuiltDir !== null && this.explicitPrebuiltDir.trim()) {
      return resolve(this.explicitPrebuiltDir.trim());
    }
    const fromEnv = process.env.ANNA_PREBUILT_DIR?.trim();
    if (fromEnv) {
      return resolve(fromEnv);
    }
    return resolve(meta.sourceRepoPath, "dist", "portable-ready");
  }

  /** Starts periodic 60s update checks (plus an immediate non-blocking startup check). */
  public start(intervalMs = 60_000): void {
    this.stop();
    this.stopped = false;
    if (!this.readBuildMeta()) return;
    void this.checkStatus(false).catch(() => {});
    this.timer = setInterval(() => {
      void this.checkStatus(false).catch(() => {});
    }, intervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Awaits any in-flight git/status inspection briefly so repo directory handles release before shutdown. */
  public async waitInFlight(timeoutMs = 2000): Promise<void> {
    const pending = this.inFlight;
    if (!pending) return;
    await Promise.race([
      pending.catch(() => undefined),
      new Promise<void>((r) => setTimeout(r, timeoutMs)),
    ]);
  }

  /**
   * Compares the running portable `build-meta.json` (`installedCommit`) against the staged
   * prebuilt release `<SourceRepo>/dist/portable-ready/nsh/build-meta.json` (`prebuiltCommit`).
   * Only marks `available = true` when the staged prebuilt package is complete, valid, and
   * built from a different commit than the currently installed version.
   */
  public async checkStatus(forceBroadcast = false): Promise<SystemUpdateStatusDTO> {
    if (this.inFlight && !forceBroadcast) {
      return this.inFlight;
    }
    const run = this.computeStatus(forceBroadcast).finally(() => {
      if (this.inFlight === run) this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  private async computeStatus(forceBroadcast: boolean): Promise<SystemUpdateStatusDTO> {
    const epoch = this.statusEpoch;
    if (process.env.ANNA_DEV_MODE === "1") {
      return { ...UNSUPPORTED_STATUS };
    }
    const meta = this.readBuildMeta();
    if (!meta) {
      return { ...UNSUPPORTED_STATUS };
    }

    // Recover from a crashed/aborted external upgrade script so `updating` never wedges forever
    if (this.updating && this.updatingStartedAt > 0 && Date.now() - this.updatingStartedAt > 120_000) {
      this.updating = false;
      this.updatingStartedAt = 0;
    }

    const prebuiltDir = this.resolvePrebuiltDir(meta);
    const prebuilt = inspectPrebuiltPortable(prebuiltDir);
    const hasRepo = existsSync(meta.sourceRepoPath);

    let repoHeadCommit: string | null = null;
    if (hasRepo) {
      const headRes = await execGit(meta.sourceRepoPath, ["rev-parse", "--short", "HEAD"], {
        allowFailure: true,
        timeoutMs: 5000,
      });
      if (headRes.exitCode === 0 && headRes.stdout.trim()) {
        repoHeadCommit = headRes.stdout.trim();
      }
    }

    const latestCommit = prebuilt.ready ? prebuilt.prebuiltCommit : null;
    let latestSubject: string | null = null;
    if (latestCommit && hasRepo) {
      const subjectRes = await execGit(meta.sourceRepoPath, ["log", "-1", "--pretty=%s", latestCommit], {
        allowFailure: true,
        timeoutMs: 5000,
      });
      if (subjectRes.exitCode === 0 && subjectRes.stdout.trim()) {
        latestSubject = subjectRes.stdout.trim();
      }
    }

    const available = Boolean(prebuilt.ready && latestCommit && !isSameCommit(meta.buildCommit, latestCommit));
    const upgradeMode: PortableUpgradeMode | undefined = prebuilt.ready
      ? resolvePortableUpgradeMode(meta.installDir, prebuiltDir, meta, prebuilt)
      : undefined;

    const activeTurnCount = Math.max(0, this.getActiveTurnCount());
    const status: SystemUpdateStatusDTO = {
      supported: true,
      available,
      updating: this.updating,
      queuedUntilIdle: this.queuedUpgrade !== null,
      activeTurnCount,
      ...(upgradeMode ? { upgradeMode } : {}),
      currentCommit: meta.buildCommit,
      latestCommit,
      latestSubject,
      sourceRepoPath: meta.sourceRepoPath,
      installDir: meta.installDir,
      prebuiltReady: prebuilt.ready,
      prebuiltDir,
      prebuiltCommit: prebuilt.prebuiltCommit,
      prebuiltAt: prebuilt.prebuiltAt,
      repoHeadCommit,
    };

    // If reloadBuildMeta() advanced statusEpoch or service stopped while awaiting git, do not broadcast stale state
    if (epoch !== this.statusEpoch || this.stopped) {
      return status;
    }

    if (available && latestCommit && (forceBroadcast || this.lastBroadcastCommit !== latestCommit)) {
      this.lastBroadcastCommit = latestCommit;
      this.journal.emitTransient({
        type: "system.updateAvailable",
        payload: status,
      });
    } else if (!available) {
      const hadUpdate = this.lastBroadcastCommit !== null;
      this.lastBroadcastCommit = null;
      if (forceBroadcast || hadUpdate) {
        this.journal.emitTransient({
          type: "system.updateAvailable",
          payload: status,
        });
      }
    }

    return status;
  }

  /**
   * Re-reads `nsh/build-meta.json` from disk after a UI-only hot swap (`upgradeMode === "ui_only"`),
   * clears `updating`, and immediately broadcasts the refreshed `system.updateAvailable` status so
   * the newly launched `ANNA.exe` sees `available: false` and the updated `currentCommit` with 0ms
   * daemon restart.
   */
  public async reloadBuildMeta(): Promise<SystemUpdateStatusDTO> {
    this.statusEpoch += 1;
    this.updating = false;
    this.updatingStartedAt = 0;
    if (this.queuedUpgrade) {
      this.queuedUpgrade = null;
      this.onDrainBarrierChanged?.(false);
    }
    this.lastBroadcastCommit = null;
    this.inFlight = null;
    return this.checkStatus(true);
  }

  /** Returns `true` when a `full_stack` upgrade is queued waiting for active turns to finish. */
  public isQueuedUntilIdle(): boolean {
    return this.queuedUpgrade !== null;
  }

  /** Cancels a pending `when_idle` upgrade and releases the drain barrier. */
  public cancelQueuedUpdate(): boolean {
    if (!this.queuedUpgrade) return false;
    this.queuedUpgrade = null;
    this.onDrainBarrierChanged?.(false);
    void this.checkStatus(true).catch(() => {});
    return true;
  }

  /**
   * Called synchronously whenever a turn finishes (`CommandBus.onTurnCleared` / `AgentTraceService.onTurnEnded`).
   * If a `full_stack` upgrade was queued under `when_idle` and active turns have now reached 0,
   * launches `upgrade-portable.ps1` immediately with zero mid-turn interruption.
   */
  public onActivityIdleCheck(): boolean {
    if (!this.queuedUpgrade || this.updating) return false;
    if (this.getActiveTurnCount() > 0) return false;
    const plan = this.queuedUpgrade;
    this.queuedUpgrade = null;
    this.updating = true;
    this.updatingStartedAt = Date.now();
    try {
      this.spawnUpgrade(plan);
      if (plan.upgradeMode === "ui_only") {
        this.onDrainBarrierChanged?.(false);
      }
      void this.checkStatus(true).catch(() => {});
      return true;
    } catch (err) {
      this.updating = false;
      this.updatingStartedAt = 0;
      this.onDrainBarrierChanged?.(false);
      console.warn("[annad] Queued idle upgrade spawn failed:", err);
      void this.checkStatus(true).catch(() => {});
      return false;
    }
  }

  /**
   * Validates the staged prebuilt portable package and launches `scripts/upgrade-portable.ps1`
   * detached from this daemon's process tree for instant zero-compile installation.
   *
   * - `mode === "immediate"` (or `applyMode === "immediate"`): launches immediately even if active
   *   turns exist, and immediately breaks out of any prior `queuedUntilIdle` queue.
   * - `mode === "idle"`: queues until all active turns reach 0 (or launches immediately when already idle).
   * - Legacy `applyMode === "when_idle"` (without explicit `mode`): `ui_only` launches immediately
   *   without touching `annad`, while `full_stack` queues while active turns > 0.
   */
  public triggerUpdate(opts?: {
    mode?: PortableUpgradeRequestMode;
    applyMode?: PortableUpgradeApplyMode;
  }): TriggerUpdateResult {
    if (process.env.ANNA_DEV_MODE === "1") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Self-update is disabled in ANNA DEV mode to protect the production installation.",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const meta = this.readBuildMeta();
    if (!meta) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Portable build-meta.json not found; self-update is only available in portable builds.",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    if (this.updating) {
      if (this.updatingStartedAt > 0 && Date.now() - this.updatingStartedAt > 120_000) {
        this.updating = false;
        this.updatingStartedAt = 0;
      } else {
        return { started: true, queuedUntilIdle: false, reason: "already_running" };
      }
    }

    const prebuiltDir = this.resolvePrebuiltDir(meta);
    const prebuilt = inspectPrebuiltPortable(prebuiltDir);
    if (!prebuilt.ready || !prebuilt.prebuiltCommit) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Prebuilt portable package is not ready at ${prebuiltDir}: ${prebuilt.reason ?? "validation failed"}`,
        JSON_RPC_ERRORS.CONFLICT,
        {
          prebuiltDir,
          missingFiles: prebuilt.missingFiles,
          reason: prebuilt.reason,
        },
      );
    }

    const scriptPath = join(meta.sourceRepoPath, "scripts", "upgrade-portable.ps1");
    if (!existsSync(scriptPath)) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Upgrade script not found: ${scriptPath}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }

    const upgradeMode = resolvePortableUpgradeMode(meta.installDir, prebuiltDir, meta, prebuilt);
    const applyMode = resolvePortableUpgradeApplyMode(opts);
    const explicitIdleMode = opts?.mode === "idle";
    const activeTurnCount = Math.max(0, this.getActiveTurnCount());
    const plan: QueuedUpgradePlan = {
      scriptPath,
      sourceRepoPath: meta.sourceRepoPath,
      installDir: meta.installDir,
      prebuiltDir,
      upgradeMode,
    };

    const shouldQueueUntilIdle =
      activeTurnCount > 0 &&
      applyMode === "when_idle" &&
      (explicitIdleMode || upgradeMode === "full_stack");

    if (shouldQueueUntilIdle) {
      this.queuedUpgrade = plan;
      this.onDrainBarrierChanged?.(true);
      void this.checkStatus(true).catch(() => {});
      return {
        started: true,
        queuedUntilIdle: true,
        activeTurnCount,
        upgradeMode,
        scriptPath,
        prebuiltDir,
        reason: "queued_until_idle",
      };
    }

    const wasQueued = this.queuedUpgrade !== null;
    this.queuedUpgrade = null;
    if (upgradeMode === "full_stack") {
      this.onDrainBarrierChanged?.(true);
    } else if (wasQueued) {
      this.onDrainBarrierChanged?.(false);
    }
    this.updating = true;
    this.updatingStartedAt = Date.now();
    try {
      this.spawnUpgrade(plan);
      void this.checkStatus(true).catch(() => {});
      return {
        started: true,
        queuedUntilIdle: false,
        activeTurnCount,
        upgradeMode,
        scriptPath,
        prebuiltDir,
      };
    } catch (err) {
      this.updating = false;
      this.updatingStartedAt = 0;
      if (upgradeMode === "full_stack") {
        this.onDrainBarrierChanged?.(false);
      }
      throw err;
    }
  }
}
