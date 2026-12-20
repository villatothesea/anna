import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  extractCargoToolVersion,
  formatCargoToolUpdateLabel,
  HUACNLEE_CARGO_REPO_URL,
  isCargoToolVersionNewer,
  resolveCargoToolTarget,
  selectCargoToolAssetName,
  type CargoToolGetStatusParams,
  type CargoToolInstallProgress,
  type CargoToolInstallResult,
  type CargoToolSetConfigPatch,
  type CargoToolStatus,
  type CargoToolTargetSpec,
  type CargoToolUpdateResult,
} from "@anna/shared";
import type { AnnaPaths } from "./config/paths.ts";
import type { SettingsRepo } from "./db/repos/settings.repo.ts";
import {
  computeSha256Hex,
  extractReleaseTagFromLocation,
  parseSha256Sums,
  type FastshCommandOutput,
  type FastshExecFn,
} from "./fastshManager.ts";

export const HUACNLEE_CARGO_LATEST_RELEASE_URL =
  "https://api.github.com/repos/huacnlee/cargo/releases/latest";
export const HUACNLEE_CARGO_WEB_LATEST_RELEASE_URL =
  "https://github.com/huacnlee/cargo/releases/latest";
export const HUACNLEE_CARGO_RELEASE_TAG_BASE_URL =
  "https://github.com/huacnlee/cargo/releases/tag";
export const HUACNLEE_CARGO_RELEASE_DOWNLOAD_BASE_URL =
  "https://github.com/huacnlee/cargo/releases/download";
export const HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME = "SHA256SUMS";

const DEFAULT_VERSION_TIMEOUT_MS = 3_000;
const DEFAULT_RELEASE_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_ARCHIVE_DOWNLOAD_TIMEOUT_MS = 120_000;
const DEFAULT_UPDATE_CHECK_TIMEOUT_MS = 4_000;
const DEFAULT_UPDATE_CHECK_CACHE_TTL_MS = 30 * 60_000;
const DEFAULT_UPDATE_CHECK_FAILURE_COOLDOWN_MS = 60_000;
const INSTALL_META_FILE = "install-meta.json";

export interface CargoToolInstallOptions {
  autoEnable?: boolean;
}

export interface CargoToolReleaseCheckResult {
  latestVersion: string | null;
  releaseTag: string | null;
  releaseUrl?: string | null;
  downloadUrl?: string | null;
  checkedAt: number;
  error: string | null;
  succeeded: boolean;
}

export type CargoArchiveExtractor = (
  archivePath: string,
  destDir: string,
  spec: CargoToolTargetSpec,
) => Promise<void>;

export interface CargoCacheManagerOptions {
  paths: AnnaPaths;
  settingsRepo?: Pick<
    SettingsRepo,
    | "getHuacnleeCargoEnabled"
    | "setHuacnleeCargoEnabled"
    | "getHuacnleeCargoHomeDir"
    | "setHuacnleeCargoHomeDir"
  >;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  execCommand?: FastshExecFn;
  extractArchive?: CargoArchiveExtractor;
  versionTimeoutMs?: number;
  releaseFetchTimeoutMs?: number;
  archiveDownloadTimeoutMs?: number;
  updateCheckTimeoutMs?: number;
  updateCheckCacheTtlMs?: number;
  updateCheckFailureCooldownMs?: number;
  now?: () => number;
}

interface GithubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

interface GithubReleasePayload {
  tag_name?: string;
  html_url?: string;
  assets?: GithubReleaseAsset[];
}

interface ResolvedCargoReleaseMeta {
  releaseTag: string;
  latestVersion: string;
  releaseUrl: string;
  assetName: string;
  archiveDownloadUrl: string | null;
  checksumDownloadUrl: string | null;
  archiveSize: number | null;
}

interface InstalledCargoMeta {
  releaseTag: string;
  version: string;
  sha256: string;
  assetName: string;
  installedAt: number;
}

function stripWinExtendedPrefix(p: string): string {
  return p.startsWith("\\\\?\\") ? p.slice(4) : p;
}

export function resolveCargoTargetsDirs(
  cargoHomeDir: string | null,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): { effectiveTargetsDir: string; resolvedTargetsDir: string | null } {
  const customHome = typeof cargoHomeDir === "string" && cargoHomeDir.trim() ? cargoHomeDir.trim() : null;
  const envCargoHome = typeof env.CARGO_HOME === "string" && env.CARGO_HOME.trim() ? env.CARGO_HOME.trim() : null;
  const homeBase =
    platform === "win32"
      ? (env.USERPROFILE?.trim() || env.HOME?.trim() || homedir())
      : (env.HOME?.trim() || homedir());
  const baseCargoHome = customHome ?? envCargoHome ?? join(homeBase, ".cargo");
  const effectiveTargetsDir = resolve(join(baseCargoHome, "targets"));

  let resolvedTargetsDir: string | null = null;
  try {
    resolvedTargetsDir = stripWinExtendedPrefix(realpathSync(effectiveTargetsDir));
  } catch {
    try {
      const parentReal = stripWinExtendedPrefix(realpathSync(dirname(effectiveTargetsDir)));
      resolvedTargetsDir = join(parentReal, "targets");
    } catch {
      resolvedTargetsDir = null;
    }
  }
  return { effectiveTargetsDir, resolvedTargetsDir };
}

function isExistingFile(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function normalizePositiveTimeout(raw: number | undefined, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.floor(raw);
}

function formatTimeoutLabel(ms: number): string {
  return ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}

function formatMegabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function isAbortOrTimeoutError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return true;
  }
  if (
    typeof DOMException !== "undefined" &&
    err instanceof DOMException &&
    (err.name === "TimeoutError" || err.name === "AbortError")
  ) {
    return true;
  }
  return false;
}

export function buildCargoReleasePageUrl(releaseTag: string): string {
  return `${HUACNLEE_CARGO_RELEASE_TAG_BASE_URL}/${encodeURIComponent(releaseTag.trim())}`;
}

export function buildCargoReleaseDownloadUrl(releaseTag: string, assetName: string): string {
  return `${HUACNLEE_CARGO_RELEASE_DOWNLOAD_BASE_URL}/${encodeURIComponent(releaseTag.trim())}/${encodeURIComponent(assetName)}`;
}

async function defaultExecCommand(
  binaryPath: string,
  args: string[],
  timeoutMs: number,
): Promise<FastshCommandOutput> {
  const proc = Bun.spawn([binaryPath, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return {
      exitCode: timedOut ? -1 : exitCode,
      stdout,
      stderr,
      timedOut,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function defaultExtractArchive(
  archivePath: string,
  destDir: string,
  spec: CargoToolTargetSpec,
): Promise<void> {
  mkdirSync(destDir, { recursive: true });
  const tarArgs = spec.ext === ".tar.gz" ? ["-xzf", archivePath, "-C", destDir] : ["-xf", archivePath, "-C", destDir];
  const tarProc = Bun.spawn(["tar", ...tarArgs], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [tarStderr, tarExit] = await Promise.all([
    new Response(tarProc.stderr).text(),
    tarProc.exited,
  ]);
  if (tarExit === 0) return;

  if (spec.ext === ".zip" && process.platform === "win32") {
    const escapedSrc = archivePath.replace(/'/g, "''");
    const escapedDst = destDir.replace(/'/g, "''");
    const psProc = Bun.spawn(
      [
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Expand-Archive -LiteralPath '${escapedSrc}' -DestinationPath '${escapedDst}' -Force`,
      ],
      {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const [psStderr, psExit] = await Promise.all([
      new Response(psProc.stderr).text(),
      psProc.exited,
    ]);
    if (psExit === 0) return;
    throw new Error(`Archive extraction failed (tar: ${tarStderr.trim()}; powershell: ${psStderr.trim()})`);
  }

  throw new Error(`Archive extraction failed (tar exit ${tarExit}): ${tarStderr.trim()}`);
}

function findExtractedBinary(rootDir: string, binaryName: string, depth = 0): string | null {
  if (depth > 4 || !existsSync(rootDir)) return null;
  const targetLower = binaryName.toLowerCase();
  const entries = readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === targetLower) {
      return fullPath;
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const found = findExtractedBinary(join(rootDir, entry.name), binaryName, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

export class CargoCacheManager {
  private readonly managedDir: string;
  private readonly managedPath: string;
  private readonly metaPath: string;
  private readonly targetSpec: CargoToolTargetSpec | null;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly settingsRepo?: Pick<
    SettingsRepo,
    | "getHuacnleeCargoEnabled"
    | "setHuacnleeCargoEnabled"
    | "getHuacnleeCargoHomeDir"
    | "setHuacnleeCargoHomeDir"
  >;
  private readonly fetchFn: typeof fetch;
  private readonly execCommand: FastshExecFn;
  private readonly extractArchive: CargoArchiveExtractor;
  private readonly versionTimeoutMs: number;
  private readonly releaseFetchTimeoutMs: number;
  private readonly archiveDownloadTimeoutMs: number;
  private readonly updateCheckTimeoutMs: number;
  private readonly updateCheckCacheTtlMs: number;
  private readonly updateCheckFailureCooldownMs: number;
  private readonly now: () => number;

  private fallbackEnabled = false;
  private fallbackCargoHomeDir: string | null = null;
  private lastError: string | null = null;
  private installing = false;
  private installProgress: CargoToolInstallProgress | null = null;
  private installInFlight: Promise<CargoToolInstallResult> | null = null;
  private releaseCache: CargoToolReleaseCheckResult | null = null;
  private releaseCheckInFlight: Promise<CargoToolReleaseCheckResult> | null = null;

  constructor(options: CargoCacheManagerOptions) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.targetSpec = resolveCargoToolTarget(this.platform, this.arch);
    this.managedDir = resolve(join(options.paths.annaHome, "tools", "huacnlee-cargo"));
    this.managedPath = resolve(
      join(this.managedDir, this.targetSpec?.binaryName ?? (this.platform === "win32" ? "cargo.exe" : "cargo")),
    );
    this.metaPath = join(this.managedDir, INSTALL_META_FILE);
    this.env = options.env ?? process.env;
    this.settingsRepo = options.settingsRepo;
    this.fetchFn = options.fetchFn ?? fetch;
    this.execCommand = options.execCommand ?? defaultExecCommand;
    this.extractArchive = options.extractArchive ?? defaultExtractArchive;
    this.versionTimeoutMs = normalizePositiveTimeout(options.versionTimeoutMs, DEFAULT_VERSION_TIMEOUT_MS);
    this.releaseFetchTimeoutMs = normalizePositiveTimeout(
      options.releaseFetchTimeoutMs,
      DEFAULT_RELEASE_FETCH_TIMEOUT_MS,
    );
    this.archiveDownloadTimeoutMs = normalizePositiveTimeout(
      options.archiveDownloadTimeoutMs,
      DEFAULT_ARCHIVE_DOWNLOAD_TIMEOUT_MS,
    );
    this.updateCheckTimeoutMs = normalizePositiveTimeout(
      options.updateCheckTimeoutMs,
      DEFAULT_UPDATE_CHECK_TIMEOUT_MS,
    );
    this.updateCheckCacheTtlMs = normalizePositiveTimeout(
      options.updateCheckCacheTtlMs,
      DEFAULT_UPDATE_CHECK_CACHE_TTL_MS,
    );
    this.updateCheckFailureCooldownMs =
      typeof options.updateCheckFailureCooldownMs === "number" &&
      Number.isFinite(options.updateCheckFailureCooldownMs) &&
      options.updateCheckFailureCooldownMs >= 0
        ? Math.floor(options.updateCheckFailureCooldownMs)
        : DEFAULT_UPDATE_CHECK_FAILURE_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
  }

  public isSupported(): boolean {
    return this.targetSpec !== null;
  }

  public getManagedDir(): string {
    return this.managedDir;
  }

  public getManagedPath(): string {
    return this.managedPath;
  }

  public isEnabled(): boolean {
    if (this.settingsRepo) {
      return this.settingsRepo.getHuacnleeCargoEnabled();
    }
    return this.fallbackEnabled;
  }

  private persistEnabled(enabled: boolean): boolean {
    const next = Boolean(enabled);
    if (this.settingsRepo) {
      return this.settingsRepo.setHuacnleeCargoEnabled(next);
    }
    this.fallbackEnabled = next;
    return next;
  }

  public getCargoHomeDir(): string | null {
    if (this.settingsRepo) {
      return this.settingsRepo.getHuacnleeCargoHomeDir();
    }
    return this.fallbackCargoHomeDir;
  }

  private persistCargoHomeDir(dir: string | null): string | null {
    const normalized = typeof dir === "string" && dir.trim().length > 0 ? dir.trim() : null;
    if (this.settingsRepo) {
      return this.settingsRepo.setHuacnleeCargoHomeDir(normalized);
    }
    this.fallbackCargoHomeDir = normalized;
    return normalized;
  }

  public isInstalledSync(): boolean {
    return this.isSupported() && isExistingFile(this.managedPath);
  }

  /**
   * Returns active `huacnlee/cargo` runtime env config (`binDir` + optional custom `cargoHomeDir`)
   * when supported, enabled, and installed; otherwise `null`.
   */
  public getActiveEnvConfigSync(): { binDir: string; cargoHomeDir: string | null } | null {
    if (!this.isSupported() || !this.isEnabled() || !this.isInstalledSync()) {
      return null;
    }
    return {
      binDir: this.managedDir,
      cargoHomeDir: this.getCargoHomeDir(),
    };
  }

  /**
   * Returns `%ANNA_HOME%/tools/huacnlee-cargo` when supported, enabled, and installed;
   * otherwise `null` (preserving default `.shared-cargo-target` behavior).
   */
  public getActiveBinDirSync(): string | null {
    return this.getActiveEnvConfigSync()?.binDir ?? null;
  }

  private readInstallMeta(): InstalledCargoMeta | null {
    if (!isExistingFile(this.metaPath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.metaPath, "utf8")) as Partial<InstalledCargoMeta>;
      if (typeof parsed.version === "string" && parsed.version.trim()) {
        return {
          releaseTag: typeof parsed.releaseTag === "string" ? parsed.releaseTag : `v${parsed.version}`,
          version: parsed.version.trim(),
          sha256: typeof parsed.sha256 === "string" ? parsed.sha256 : "",
          assetName: typeof parsed.assetName === "string" ? parsed.assetName : "",
          installedAt: typeof parsed.installedAt === "number" ? parsed.installedAt : 0,
        };
      }
    } catch {
      // ignore corrupted metadata
    }
    return null;
  }

  private writeInstallMeta(meta: InstalledCargoMeta): void {
    mkdirSync(this.managedDir, { recursive: true });
    writeFileSync(this.metaPath, JSON.stringify(meta, null, 2), "utf8");
  }

  private setInstallProgress(progress: CargoToolInstallProgress | null): void {
    this.installProgress = progress ? { ...progress } : null;
  }

  private safeRemove(targetPath: string): void {
    try {
      if (existsSync(targetPath)) {
        rmSync(targetPath, { recursive: true, force: true });
      }
    } catch {
      // best-effort cleanup
    }
  }

  private isReleaseCacheFresh(cache: CargoToolReleaseCheckResult, nowMs: number): boolean {
    const ttl = cache.succeeded
      ? this.updateCheckCacheTtlMs
      : this.updateCheckFailureCooldownMs;
    return nowMs - cache.checkedAt < ttl;
  }

  private recordReleaseCache(entry: CargoToolReleaseCheckResult): CargoToolReleaseCheckResult {
    this.releaseCache = entry;
    return entry;
  }

  private buildGithubApiHeaders(): Record<string, string> {
    const token = this.env.GITHUB_TOKEN?.trim() || this.env.GH_TOKEN?.trim();
    return {
      Accept: "application/vnd.github+json",
      "User-Agent": "ANNA-Daemon",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    timeoutMessage: string,
    networkErrorPrefix: string,
  ): Promise<{ response: Response; signal: AbortSignal }> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort(new Error(timeoutMessage));
      } catch {
        controller.abort();
      }
    }, timeoutMs);
    try {
      const response = await this.fetchFn(url, { ...init, signal: controller.signal });
      return { response, signal: controller.signal };
    } catch (err) {
      if (isAbortOrTimeoutError(err, controller.signal)) {
        throw new Error(timeoutMessage);
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`${networkErrorPrefix}：${detail}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private async readResponseBodyWithTimeout<T>(
    promise: Promise<T>,
    signal: AbortSignal,
    timeoutMessage: string,
    networkErrorPrefix: string,
  ): Promise<T> {
    try {
      const val = await promise;
      if (signal.aborted) throw new Error(timeoutMessage);
      return val;
    } catch (err) {
      if (err instanceof Error && err.message === timeoutMessage) throw err;
      if (isAbortOrTimeoutError(err, signal)) throw new Error(timeoutMessage);
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`${networkErrorPrefix}：${detail}`);
    }
  }

  private async fetchLatestReleaseViaWebRedirect(
    spec: CargoToolTargetSpec,
    timeoutMs: number,
    timeoutMsg: string,
    networkErrPrefix: string,
  ): Promise<ResolvedCargoReleaseMeta> {
    const { response } = await this.fetchWithTimeout(
      HUACNLEE_CARGO_WEB_LATEST_RELEASE_URL,
      {
        redirect: "manual",
        headers: {
          "User-Agent": "ANNA-Daemon",
          Accept: "text/html,application/xhtml+xml",
        },
      },
      timeoutMs,
      timeoutMsg,
      networkErrPrefix,
    );
    const location = response.headers?.get?.("location") ?? null;
    const releaseTag =
      extractReleaseTagFromLocation(location) ?? extractReleaseTagFromLocation(response.url);
    if (!releaseTag) {
      if (response.status >= 400) throw new Error(`HTTP ${response.status}`);
      throw new Error("未从 GitHub 重定向响应头解析到有效版本标签");
    }
    const latestVersion = extractCargoToolVersion(releaseTag);
    if (!latestVersion) {
      throw new Error(`无法解析 huacnlee/cargo 版本标签 "${releaseTag}"`);
    }
    const assetName =
      selectCargoToolAssetName(this.platform, this.arch, latestVersion) ??
      `cargo-${latestVersion}-${spec.target}${spec.ext}`;
    return {
      releaseTag,
      latestVersion,
      releaseUrl: buildCargoReleasePageUrl(releaseTag),
      assetName,
      archiveDownloadUrl: buildCargoReleaseDownloadUrl(releaseTag, assetName),
      checksumDownloadUrl: buildCargoReleaseDownloadUrl(releaseTag, HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME),
      archiveSize: null,
    };
  }

  private async resolveLatestReleaseMeta(
    spec: CargoToolTargetSpec,
    timeoutMs: number,
    timeoutMsg: string,
    networkErrPrefix: string,
  ): Promise<ResolvedCargoReleaseMeta> {
    const { response, signal } = await this.fetchWithTimeout(
      HUACNLEE_CARGO_LATEST_RELEASE_URL,
      { headers: this.buildGithubApiHeaders() },
      timeoutMs,
      timeoutMsg,
      networkErrPrefix,
    );

    if (response.ok) {
      const payload = (await this.readResponseBodyWithTimeout(
        response.json(),
        signal,
        timeoutMsg,
        networkErrPrefix,
      )) as GithubReleasePayload;
      const releaseTag = typeof payload?.tag_name === "string" ? payload.tag_name.trim() : "";
      const latestVersion = extractCargoToolVersion(releaseTag);
      if (!latestVersion) {
        throw new Error("huacnlee/cargo latest release payload is missing a valid version tag");
      }
      const assets = Array.isArray(payload.assets) ? payload.assets : [];
      const suffix = `-${spec.target}${spec.ext}`.toLowerCase();
      const canonicalName =
        selectCargoToolAssetName(this.platform, this.arch, latestVersion) ??
        `cargo-${latestVersion}-${spec.target}${spec.ext}`;
      const archiveAsset =
        assets.find((a) => a.name === canonicalName) ??
        assets.find(
          (a) =>
            a.name.toLowerCase().startsWith("cargo-") &&
            a.name.toLowerCase().endsWith(suffix),
        );
      const checksumAsset =
        assets.find((a) => a.name === HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME) ??
        assets.find((a) => a.name.toUpperCase() === "SHA256SUMS.TXT");
      const archiveSize =
        typeof archiveAsset?.size === "number" &&
        Number.isFinite(archiveAsset.size) &&
        archiveAsset.size > 0
          ? Math.floor(archiveAsset.size)
          : null;
      const htmlUrl =
        typeof payload.html_url === "string" && payload.html_url.trim()
          ? payload.html_url.trim()
          : buildCargoReleasePageUrl(releaseTag);

      return {
        releaseTag,
        latestVersion,
        releaseUrl: htmlUrl,
        assetName: archiveAsset?.name ?? canonicalName,
        archiveDownloadUrl: archiveAsset?.browser_download_url ?? null,
        checksumDownloadUrl: checksumAsset?.browser_download_url ?? null,
        archiveSize,
      };
    }

    if (response.status === 403 || response.status === 429) {
      try {
        return await this.fetchLatestReleaseViaWebRedirect(spec, timeoutMs, timeoutMsg, networkErrPrefix);
      } catch (fallbackErr) {
        const detail = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        throw new Error(
          `GitHub Releases returned HTTP ${response.status}（可能是网络受限或 GitHub 匿名限流），且页面重定向回退失败：${detail}`,
        );
      }
    }

    throw new Error(`GitHub Releases returned HTTP ${response.status}`);
  }

  public async checkLatestRelease(forceRefresh = false): Promise<CargoToolReleaseCheckResult> {
    if (!this.targetSpec) {
      return {
        latestVersion: null,
        releaseTag: null,
        releaseUrl: null,
        downloadUrl: null,
        checkedAt: this.now(),
        error: "Unsupported platform/architecture",
        succeeded: false,
      };
    }
    const nowMs = this.now();
    if (!forceRefresh && this.releaseCache && this.isReleaseCacheFresh(this.releaseCache, nowMs)) {
      return { ...this.releaseCache };
    }
    if (!forceRefresh && this.releaseCheckInFlight) {
      return { ...(await this.releaseCheckInFlight) };
    }

    const spec = this.targetSpec;
    const timeoutMsg = `检查 huacnlee/cargo 官方最新版本超时（超过 ${formatTimeoutLabel(this.updateCheckTimeoutMs)}）`;
    const task = (async (): Promise<CargoToolReleaseCheckResult> => {
      try {
        const meta = await this.resolveLatestReleaseMeta(
          spec,
          this.updateCheckTimeoutMs,
          timeoutMsg,
          "检查 huacnlee/cargo 官方最新版本失败（网络错误）",
        );
        return this.recordReleaseCache({
          latestVersion: meta.latestVersion,
          releaseTag: meta.releaseTag,
          releaseUrl: meta.releaseUrl,
          downloadUrl:
            meta.archiveDownloadUrl ??
            buildCargoReleaseDownloadUrl(meta.releaseTag, meta.assetName),
          checkedAt: this.now(),
          error: null,
          succeeded: true,
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return this.recordReleaseCache({
          latestVersion: null,
          releaseTag: null,
          releaseUrl: null,
          downloadUrl: null,
          checkedAt: this.now(),
          error: detail,
          succeeded: false,
        });
      }
    })();

    this.releaseCheckInFlight = task;
    try {
      return { ...(await task) };
    } finally {
      if (this.releaseCheckInFlight === task) {
        this.releaseCheckInFlight = null;
      }
    }
  }

  private async detectInstalledVersion(): Promise<{
    version: string | null;
    rawVersionOutput: string | null;
  }> {
    if (!this.isInstalledSync()) {
      return { version: null, rawVersionOutput: null };
    }
    let rawVersionOutput: string | null = null;
    let parsedFromBinary: string | null = null;
    try {
      const out = await this.execCommand(this.managedPath, ["--version"], this.versionTimeoutMs);
      const firstLine = (out.stdout || out.stderr).trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
      if (out.exitCode === 0 && firstLine) {
        rawVersionOutput = firstLine.slice(0, 120);
        parsedFromBinary = extractCargoToolVersion(firstLine);
      }
    } catch {
      // fall through to install-meta.json if present
    }
    const meta = this.readInstallMeta();
    const version = meta?.version ?? parsedFromBinary;
    return { version, rawVersionOutput };
  }

  private async buildStatus(options?: CargoToolGetStatusParams): Promise<CargoToolStatus> {
    const supported = this.isSupported();
    const installed = this.isInstalledSync();
    const enabled = this.isEnabled();
    const { version, rawVersionOutput } = installed
      ? await this.detectInstalledVersion()
      : { version: null, rawVersionOutput: null };

    const shouldCheckUpdate =
      supported &&
      (options?.forceRefresh === true || options?.checkUpdate !== false);
    const releaseCheck = shouldCheckUpdate
      ? await this.checkLatestRelease(options?.forceRefresh === true)
      : this.releaseCache;

    const latestVersion = releaseCheck?.latestVersion ?? null;
    const updateAvailable = installed && isCargoToolVersionNewer(version, latestVersion);
    const updateLabel = updateAvailable ? formatCargoToolUpdateLabel(version, latestVersion) : null;

    const cargoHomeDir = this.getCargoHomeDir();
    const { effectiveTargetsDir, resolvedTargetsDir } = resolveCargoTargetsDirs(
      cargoHomeDir,
      this.env,
      this.platform,
    );

    return {
      supported,
      enabled,
      installed,
      cargoHomeDir,
      effectiveTargetsDir,
      resolvedTargetsDir,
      binaryPath: installed ? this.managedPath : null,
      managedPath: this.managedPath,
      managedDir: this.managedDir,
      version,
      rawVersionOutput,
      latestVersion,
      releaseUrl: releaseCheck?.releaseUrl ?? null,
      repoUrl: HUACNLEE_CARGO_REPO_URL,
      updateAvailable,
      updateLabel,
      checkedAt: releaseCheck?.checkedAt ?? null,
      checkError: releaseCheck?.error ?? null,
      installing: this.installing,
      installProgress: this.installProgress ? { ...this.installProgress } : null,
      lastError: this.lastError,
    };
  }

  public async getStatus(options?: CargoToolGetStatusParams): Promise<CargoToolStatus> {
    return this.buildStatus(options);
  }

  public async setEnabled(enabled: boolean): Promise<CargoToolStatus> {
    this.persistEnabled(Boolean(enabled));
    this.lastError = null;
    return this.buildStatus({ checkUpdate: false });
  }

  public async setConfig(patch: CargoToolSetConfigPatch): Promise<CargoToolStatus> {
    if (patch.enabled !== undefined) {
      this.persistEnabled(Boolean(patch.enabled));
    }
    if (patch.cargoHomeDir !== undefined) {
      this.persistCargoHomeDir(patch.cargoHomeDir);
    }
    this.lastError = null;
    return this.buildStatus({ checkUpdate: false });
  }

  public async install(options?: CargoToolInstallOptions): Promise<CargoToolInstallResult> {
    if (!this.targetSpec) {
      const msg = `huacnlee/cargo does not have a prebuilt release for ${this.platform}/${this.arch}.`;
      this.lastError = msg;
      throw new Error(msg);
    }
    if (this.installInFlight) {
      return this.installInFlight;
    }
    this.installing = true;
    this.lastError = null;
    const task = this.performInstall({ autoEnable: options?.autoEnable, isUpdate: false });
    this.installInFlight = task;
    try {
      return await task;
    } finally {
      this.installing = false;
      this.installProgress = null;
      if (this.installInFlight === task) {
        this.installInFlight = null;
      }
    }
  }

  public async update(options?: CargoToolInstallOptions): Promise<CargoToolUpdateResult> {
    if (!this.targetSpec) {
      const msg = `huacnlee/cargo does not have a prebuilt release for ${this.platform}/${this.arch}.`;
      this.lastError = msg;
      throw new Error(msg);
    }
    if (this.installInFlight) {
      const res = await this.installInFlight;
      return { ...res, previousVersion: null };
    }
    const { version: previousVersion } = await this.detectInstalledVersion();
    this.installing = true;
    this.lastError = null;
    const task = this.performInstall({ autoEnable: options?.autoEnable, isUpdate: true });
    this.installInFlight = task;
    try {
      const res = await task;
      return { ...res, previousVersion };
    } finally {
      this.installing = false;
      this.installProgress = null;
      if (this.installInFlight === task) {
        this.installInFlight = null;
      }
    }
  }

  private async readArchiveBytes(
    res: Response,
    assetName: string,
    fallbackTotalBytes: number | null,
    startedAt: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const contentLengthHeader = res.headers?.get?.("content-length");
    const parsedHeaderBytes = contentLengthHeader ? Number(contentLengthHeader) : Number.NaN;
    const totalBytes =
      Number.isFinite(parsedHeaderBytes) && parsedHeaderBytes > 0
        ? Math.floor(parsedHeaderBytes)
        : fallbackTotalBytes;

    const reader = res.body?.getReader?.();
    if (!reader) {
      const buf = await this.readResponseBodyWithTimeout(
        res.arrayBuffer(),
        signal,
        `下载 ${assetName} 超时`,
        `下载 ${assetName} 失败`,
      );
      return new Uint8Array(buf);
    }

    const chunks: Uint8Array[] = [];
    let downloadedBytes = 0;
    try {
      while (true) {
        const step = await reader.read();
        if (signal.aborted) throw new Error(`下载 ${assetName} 超时`);
        if (step.done) break;
        if (step.value && step.value.byteLength > 0) {
          chunks.push(step.value);
          downloadedBytes += step.value.byteLength;
          this.setInstallProgress({
            stage: "downloading_archive",
            downloadedBytes,
            totalBytes,
            message:
              totalBytes && totalBytes > 0
                ? `正在下载 ${assetName}（${formatMegabytes(downloadedBytes)} / ${formatMegabytes(totalBytes)} MB）…`
                : `正在下载 ${assetName}（已下载 ${formatMegabytes(downloadedBytes)} MB）…`,
            startedAt,
          });
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }

    const merged = new Uint8Array(downloadedBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  private replaceManagedBinaryAtomically(tmpBinaryPath: string): void {
    try {
      renameSync(tmpBinaryPath, this.managedPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const isLockError = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!isLockError || !existsSync(this.managedPath)) {
        throw err;
      }
      const backupPath = join(
        this.managedDir,
        `cargo-${randomBytes(6).toString("hex")}.old`,
      );
      renameSync(this.managedPath, backupPath);
      try {
        renameSync(tmpBinaryPath, this.managedPath);
      } catch (swapErr) {
        try {
          renameSync(backupPath, this.managedPath);
        } catch {
          // best-effort rollback
        }
        throw swapErr;
      }
      this.safeRemove(backupPath);
    }
  }

  private cleanupTempFiles(): void {
    if (!existsSync(this.managedDir)) return;
    try {
      for (const entry of readdirSync(this.managedDir)) {
        if (/^(?:\.stage-|cargo-[0-9a-f]+\.(?:tmp|old|zip|tar\.gz))/i.test(entry)) {
          this.safeRemove(join(this.managedDir, entry));
        }
      }
    } catch {
      // ignore cleanup errors
    }
  }

  private async performInstall(options: {
    autoEnable?: boolean;
    isUpdate?: boolean;
  }): Promise<CargoToolInstallResult> {
    const spec = this.targetSpec!;
    const startedAt = this.now();
    let archiveTmpPath: string | null = null;
    let stageDir: string | null = null;
    let binaryTmpPath: string | null = null;

    try {
      this.setInstallProgress({
        stage: "fetching_release",
        downloadedBytes: 0,
        totalBytes: null,
        message: "正在获取 huacnlee/cargo 最新版本信息…",
        startedAt,
      });

      const releaseMeta = await this.resolveLatestReleaseMeta(
        spec,
        this.releaseFetchTimeoutMs,
        `获取 huacnlee/cargo 最新版本信息超时（超过 ${formatTimeoutLabel(this.releaseFetchTimeoutMs)}）`,
        "获取 huacnlee/cargo 最新版本信息失败（网络错误）",
      );
      if (!releaseMeta.archiveDownloadUrl) {
        throw new Error(`huacnlee/cargo release is missing expected asset "${releaseMeta.assetName}".`);
      }
      if (!releaseMeta.checksumDownloadUrl) {
        throw new Error(`huacnlee/cargo release is missing "${HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME}".`);
      }

      this.setInstallProgress({
        stage: "downloading_checksum",
        downloadedBytes: 0,
        totalBytes: null,
        message: `正在下载校验文件 ${HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME}…`,
        startedAt,
      });

      const { response: checksumRes, signal: checksumSignal } = await this.fetchWithTimeout(
        releaseMeta.checksumDownloadUrl,
        { headers: { "User-Agent": "ANNA-Daemon" } },
        this.releaseFetchTimeoutMs,
        `下载 ${HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME} 超时`,
        `下载 ${HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME} 失败`,
      );
      if (!checksumRes.ok) {
        throw new Error(
          `Failed to download ${HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME} (HTTP ${checksumRes.status}).`,
        );
      }
      const checksumText = await this.readResponseBodyWithTimeout(
        checksumRes.text(),
        checksumSignal,
        `下载 ${HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME} 超时`,
        `下载 ${HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME} 失败`,
      );
      const expectedSha256 = parseSha256Sums(checksumText, releaseMeta.assetName);
      if (!expectedSha256) {
        throw new Error(
          `SHA-256 entry for "${releaseMeta.assetName}" not found in ${HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME}.`,
        );
      }

      this.setInstallProgress({
        stage: "downloading_archive",
        downloadedBytes: 0,
        totalBytes: releaseMeta.archiveSize,
        message: `正在下载 ${releaseMeta.assetName}…`,
        startedAt,
      });

      const { response: archiveRes, signal: archiveSignal } = await this.fetchWithTimeout(
        releaseMeta.archiveDownloadUrl,
        { headers: { "User-Agent": "ANNA-Daemon" } },
        this.archiveDownloadTimeoutMs,
        `下载 ${releaseMeta.assetName} 超时（超过 ${formatTimeoutLabel(this.archiveDownloadTimeoutMs)}）`,
        `下载 ${releaseMeta.assetName} 失败（网络错误）`,
      );
      if (!archiveRes.ok) {
        throw new Error(`Failed to download "${releaseMeta.assetName}" (HTTP ${archiveRes.status}).`);
      }
      const archiveBytes = await this.readArchiveBytes(
        archiveRes,
        releaseMeta.assetName,
        releaseMeta.archiveSize,
        startedAt,
        archiveSignal,
      );
      if (archiveBytes.byteLength === 0) {
        throw new Error(`Downloaded "${releaseMeta.assetName}" is empty.`);
      }

      this.setInstallProgress({
        stage: "verifying",
        downloadedBytes: archiveBytes.byteLength,
        totalBytes: archiveBytes.byteLength,
        message: "正在校验 SHA-256…",
        startedAt,
      });

      mkdirSync(this.managedDir, { recursive: true });
      archiveTmpPath = join(
        this.managedDir,
        `cargo-${randomBytes(6).toString("hex")}${spec.ext}`,
      );
      writeFileSync(archiveTmpPath, archiveBytes);

      const actualSha256 = computeSha256Hex(archiveBytes);
      if (actualSha256 !== expectedSha256) {
        this.safeRemove(archiveTmpPath);
        archiveTmpPath = null;
        throw new Error(
          `SHA-256 mismatch for "${releaseMeta.assetName}": expected ${expectedSha256}, got ${actualSha256}.`,
        );
      }

      this.setInstallProgress({
        stage: "extracting",
        downloadedBytes: archiveBytes.byteLength,
        totalBytes: archiveBytes.byteLength,
        message: `正在解压 ${releaseMeta.assetName}…`,
        startedAt,
      });

      stageDir = join(this.managedDir, `.stage-${randomBytes(6).toString("hex")}`);
      await this.extractArchive(archiveTmpPath, stageDir, spec);
      this.safeRemove(archiveTmpPath);
      archiveTmpPath = null;

      const extractedBinary = findExtractedBinary(stageDir, spec.binaryName);
      if (!extractedBinary) {
        throw new Error(`Extracted archive "${releaseMeta.assetName}" does not contain "${spec.binaryName}".`);
      }

      this.setInstallProgress({
        stage: "installing",
        downloadedBytes: archiveBytes.byteLength,
        totalBytes: archiveBytes.byteLength,
        message: options.isUpdate ? `正在更新 ${spec.binaryName}…` : `正在安装 ${spec.binaryName}…`,
        startedAt,
      });

      binaryTmpPath = join(this.managedDir, `cargo-${randomBytes(6).toString("hex")}.tmp`);
      renameSync(extractedBinary, binaryTmpPath);
      if (this.platform !== "win32") {
        chmodSync(binaryTmpPath, 0o755);
      }
      this.replaceManagedBinaryAtomically(binaryTmpPath);
      binaryTmpPath = null;

      this.safeRemove(stageDir);
      stageDir = null;
      this.cleanupTempFiles();

      this.writeInstallMeta({
        releaseTag: releaseMeta.releaseTag,
        version: releaseMeta.latestVersion,
        sha256: actualSha256,
        assetName: releaseMeta.assetName,
        installedAt: this.now(),
      });

      if (options.autoEnable === true && !this.isEnabled()) {
        this.persistEnabled(true);
      }

      this.recordReleaseCache({
        latestVersion: releaseMeta.latestVersion,
        releaseTag: releaseMeta.releaseTag,
        releaseUrl: releaseMeta.releaseUrl,
        downloadUrl: releaseMeta.archiveDownloadUrl,
        checkedAt: this.now(),
        error: null,
        succeeded: true,
      });

      this.lastError = null;
      this.installing = false;
      this.installProgress = null;
      const status = await this.buildStatus({ checkUpdate: false });
      return {
        ok: true,
        installedPath: this.managedPath,
        version: status.version,
        sha256: actualSha256,
        assetName: releaseMeta.assetName,
        releaseTag: releaseMeta.releaseTag,
        status,
      };
    } catch (err) {
      if (archiveTmpPath) this.safeRemove(archiveTmpPath);
      if (stageDir) this.safeRemove(stageDir);
      if (binaryTmpPath) this.safeRemove(binaryTmpPath);
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      throw err;
    }
  }

  public async uninstall(): Promise<CargoToolStatus> {
    if (this.installInFlight) {
      const msg = "Cannot uninstall huacnlee/cargo while an installation or update is in progress.";
      this.lastError = msg;
      throw new Error(msg);
    }

    if (this.isEnabled()) {
      this.persistEnabled(false);
    }

    if (existsSync(this.managedPath)) {
      try {
        rmSync(this.managedPath, { force: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = `Failed to remove managed ${this.targetSpec?.binaryName ?? "cargo"}: ${msg}`;
        throw new Error(this.lastError);
      }
    }
    this.safeRemove(this.metaPath);
    this.cleanupTempFiles();

    try {
      if (existsSync(this.managedDir) && readdirSync(this.managedDir).length === 0) {
        rmdirSync(this.managedDir);
      }
    } catch {
      // ignore if non-empty or locked
    }

    this.lastError = null;
    return this.buildStatus({ checkUpdate: false });
  }
}
