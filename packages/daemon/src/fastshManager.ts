import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import {
  DEFAULT_FASTSH_PRESET,
  FASTSH_PRESETS,
  formatFastshUpdateLabel,
  isFastshVersionNewer,
  type FastshBinarySource,
  type FastshBuiltinPresetId,
  type FastshConfig,
  type FastshDoctorResult,
  type FastshGetStatusParams,
  type FastshInstallProgress,
  type FastshInstallResult,
  type FastshInstallStage,
  type FastshPresetId,
  type FastshReloadIdleWorkersResult,
  type FastshRuntimeOptions,
  type FastshStatus,
  type FastshUpdateResult,
  type FastshWorkerReloadSummary,
} from "@anna/shared";
import type { AnnaPaths } from "./config/paths.ts";

export const FASTSH_LATEST_RELEASE_URL =
  "https://api.github.com/repos/QwinkleTee/fastsh/releases/latest";
export const FASTSH_WEB_LATEST_RELEASE_URL =
  "https://github.com/QwinkleTee/fastsh/releases/latest";
export const FASTSH_RELEASE_TAG_BASE_URL =
  "https://github.com/QwinkleTee/fastsh/releases/tag";
export const FASTSH_RELEASE_DOWNLOAD_BASE_URL =
  "https://github.com/QwinkleTee/fastsh/releases/download";
export const FASTSH_CHECKSUMS_ASSET_NAME = "SHA256SUMS.txt";
export const FASTSH_INACTIVE_CONFIG_HASH = createHash("sha256")
  .update("fastsh:inactive")
  .digest("hex")
  .slice(0, 12);
const DEFAULT_VERSION_TIMEOUT_MS = 3_000;
const DEFAULT_DOCTOR_TIMEOUT_MS = 5_000;
const DEFAULT_RELEASE_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_BINARY_DOWNLOAD_TIMEOUT_MS = 90_000;
const DEFAULT_UPDATE_CHECK_TIMEOUT_MS = 4_000;
const DEFAULT_UPDATE_CHECK_CACHE_TTL_MS = 30 * 60_000;
const DEFAULT_UPDATE_CHECK_FAILURE_COOLDOWN_MS = 60_000;
const MAX_DOCTOR_OUTPUT_CHARS = 4_000;

export interface FastshStdioMcpServerSpec {
  name: "fastsh";
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface FastshCommandOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export type FastshExecFn = (
  binaryPath: string,
  args: string[],
  timeoutMs: number,
) => Promise<FastshCommandOutput>;

export interface FastshSetConfigPatch {
  enabled?: boolean;
  binaryPath?: string | null;
  preset?: FastshPresetId;
  fenceToWorktree?: boolean;
  maxOutputBytes?: number;
  disableCache?: boolean;
  noBuiltin?: string;
  fallbackEncoding?: string;
  extraArgs?: string[];
  resetDefaults?: boolean;
}

export interface FastshInstallOptions {
  autoEnable?: boolean;
}

export interface FastshUpdateOptions {
  autoEnable?: boolean;
}

export type FastshGetStatusOptions = FastshGetStatusParams;

export interface FastshReleaseCheckResult {
  latestVersion: string | null;
  releaseTag: string | null;
  releaseUrl?: string | null;
  downloadUrl?: string | null;
  checkedAt: number;
  error: string | null;
  succeeded: boolean;
}

export interface FastshWorkerReloadHooks {
  /** Invoked whenever `configHash` changes or `reloadIdleWorkers()` is called. */
  reconcileWorkers: (configHash: string) => Promise<FastshWorkerReloadSummary>;
  /** Returns count of currently running Workers still using an older `configHash`. */
  getPendingRunningWorkersCount: (configHash: string) => number;
}

export interface FastshManagerOptions {
  paths: AnnaPaths;
  /** Override `process.platform` (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
  /** Override `process.arch` (defaults to `process.arch`). */
  arch?: string;
  /** Override environment variables for `%LOCALAPPDATA%` / `PATH` probing. */
  env?: NodeJS.ProcessEnv;
  /** Override fetch implementation for GitHub release / asset downloads. */
  fetchFn?: typeof fetch;
  /** Override subprocess execution for `--version` and `doctor`. */
  execCommand?: FastshExecFn;
  /** Override PATH lookup for `fastsh.exe`. */
  findInPath?: (env: NodeJS.ProcessEnv) => string | null;
  /** Timeout (ms) for `fastsh.exe --version` (default 3000). */
  versionTimeoutMs?: number;
  /** Timeout (ms) for `fastsh.exe doctor` (default 5000). */
  doctorTimeoutMs?: number;
  /** Timeout (ms) for GitHub Release JSON and SHA256SUMS.txt requests (default 15000). */
  releaseFetchTimeoutMs?: number;
  /** Timeout (ms) for FastSH binary download (default 90000). */
  binaryDownloadTimeoutMs?: number;
  /** Short timeout (ms) for official latest-release version check (default 4000). */
  updateCheckTimeoutMs?: number;
  /** In-memory cache TTL (ms) for successful official latest-release checks (default 30 min). */
  updateCheckCacheTtlMs?: number;
  /** Short cooldown (ms) after a failed official latest-release check to avoid repeated stalls (default 60s). */
  updateCheckFailureCooldownMs?: number;
  /** Clock provider for deterministic testing (default `() => Date.now()`). */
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

interface ResolvedFastshReleaseMeta {
  releaseTag: string;
  latestVersion: string;
  releaseUrl: string;
  binaryDownloadUrl: string | null;
  checksumDownloadUrl: string | null;
  binarySize: number | null;
  fromWebFallback: boolean;
}

interface ResolvedBinary {
  installed: boolean;
  source: FastshBinarySource;
  binaryPath: string | null;
}

const BUILTIN_PRESET_IDS: readonly FastshBuiltinPresetId[] = [
  "standard",
  "large-output",
  "unlimited",
];

function isBuiltinPreset(val: unknown): val is FastshBuiltinPresetId {
  return typeof val === "string" && BUILTIN_PRESET_IDS.includes(val as FastshBuiltinPresetId);
}

function isExistingFile(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function normalizeExtraArgs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

function normalizeMaxOutputBytes(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  const floored = Math.floor(raw);
  return floored >= 0 ? floored : fallback;
}

function normalizePositiveTimeout(raw: number | undefined, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return fallback;
  }
  return Math.floor(raw);
}

function formatTimeoutLabel(ms: number): string {
  return ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}

function formatMegabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function formatBinaryDownloadMessage(
  assetName: string,
  downloadedBytes: number,
  totalBytes: number | null,
): string {
  if (totalBytes !== null && totalBytes > 0) {
    return `正在下载 ${assetName}（${formatMegabytes(downloadedBytes)} / ${formatMegabytes(totalBytes)} MB）…`;
  }
  return `正在下载 ${assetName}（已下载 ${formatMegabytes(downloadedBytes)} MB）…`;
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

export function cloneFastshPreset(preset: FastshBuiltinPresetId): FastshRuntimeOptions {
  const base = FASTSH_PRESETS[preset];
  return {
    fenceToWorktree: base.fenceToWorktree,
    maxOutputBytes: base.maxOutputBytes,
    disableCache: base.disableCache,
    noBuiltin: base.noBuiltin,
    fallbackEncoding: base.fallbackEncoding,
    extraArgs: [...base.extraArgs],
  };
}

export function inferFastshPreset(opts: FastshRuntimeOptions): FastshPresetId {
  for (const id of BUILTIN_PRESET_IDS) {
    const p = FASTSH_PRESETS[id];
    if (
      opts.fenceToWorktree === p.fenceToWorktree &&
      opts.maxOutputBytes === p.maxOutputBytes &&
      opts.disableCache === p.disableCache &&
      opts.noBuiltin === p.noBuiltin &&
      opts.fallbackEncoding === p.fallbackEncoding &&
      opts.extraArgs.length === p.extraArgs.length &&
      opts.extraArgs.every((a, idx) => a === p.extraArgs[idx])
    ) {
      return id;
    }
  }
  return "custom";
}

export function computeFastshConfigHash(input: {
  supported: boolean;
  enabled: boolean;
  installed: boolean;
  binaryPath: string | null;
  options: FastshRuntimeOptions;
}): string {
  if (!input.supported || !input.enabled || !input.installed || !input.binaryPath) {
    return FASTSH_INACTIVE_CONFIG_HASH;
  }
  const canonical = JSON.stringify({
    enabled: true,
    binaryPath: resolve(input.binaryPath),
    fenceToWorktree: input.options.fenceToWorktree,
    maxOutputBytes: input.options.maxOutputBytes,
    disableCache: input.options.disableCache,
    noBuiltin: input.options.noBuiltin,
    fallbackEncoding: input.options.fallbackEncoding,
    extraArgs: input.options.extraArgs,
  });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 12);
}

export function selectFastshAssetName(arch: string): string {
  return arch.toLowerCase() === "arm64"
    ? "fastsh-windows-arm64.exe"
    : "fastsh-windows-x86_64.exe";
}

export function buildFastshReleasePageUrl(releaseTag: string): string {
  return `${FASTSH_RELEASE_TAG_BASE_URL}/${encodeURIComponent(releaseTag.trim())}`;
}

export function buildFastshReleaseDownloadUrl(releaseTag: string, assetName: string): string {
  return `${FASTSH_RELEASE_DOWNLOAD_BASE_URL}/${encodeURIComponent(releaseTag.trim())}/${encodeURIComponent(assetName)}`;
}

export function extractReleaseTagFromLocation(
  locationOrUrl: string | null | undefined,
): string | null {
  const raw = (locationOrUrl ?? "").trim();
  if (!raw) return null;
  const match = raw.match(/\/releases\/tag\/([^/?#]+)/i);
  if (!match?.[1]) return null;
  try {
    const decoded = decodeURIComponent(match[1]).trim();
    return decoded || null;
  } catch {
    return match[1].trim() || null;
  }
}

export function parseFastshVersion(rawOutput: string): string | null {
  const trimmed = rawOutput.trim();
  if (!trimmed) return null;
  const firstLine = trimmed.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!firstLine) return null;
  const semverMatch = firstLine.match(/\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/);
  if (semverMatch?.[1]) {
    return semverMatch[1];
  }
  return firstLine.slice(0, 64);
}

export function parseSha256Sums(content: string, assetName: string): string | null {
  const target = assetName.trim().toLowerCase();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+[*]?(.+)$/);
    if (!match) continue;
    const digest = match[1]!.toLowerCase();
    const rawFile = match[2]!.trim().replace(/^\.\/|^\.\\/, "");
    const fileName = basename(rawFile).toLowerCase();
    if (fileName === target || rawFile.toLowerCase() === target) {
      return digest;
    }
  }
  return null;
}

export function computeSha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function defaultFindInPath(env: NodeJS.ProcessEnv): string | null {
  const pathVal = env.PATH ?? env.Path ?? "";
  if (!pathVal) return null;
  for (const rawDir of pathVal.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const candidate = join(dir, "fastsh.exe");
    if (isExistingFile(candidate)) {
      return resolve(candidate);
    }
  }
  return null;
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

export function buildFastshWorkerMcpSpec(
  binaryPath: string,
  workerCwd: string,
  options: FastshRuntimeOptions = FASTSH_PRESETS.standard,
): FastshStdioMcpServerSpec {
  const normalizedRoot = resolve(workerCwd);
  const extraArgs = normalizeExtraArgs(options.extraArgs);
  const args = options.fenceToWorktree
    ? ["mcp", "--root", normalizedRoot, ...extraArgs]
    : ["mcp", ...extraArgs];

  const env: Record<string, string> = {};
  if (options.fenceToWorktree) {
    env.FASTSH_ROOT = normalizedRoot;
  }
  env.FASTSH_MAX_OUTPUT_BYTES = String(
    normalizeMaxOutputBytes(options.maxOutputBytes, FASTSH_PRESETS.standard.maxOutputBytes),
  );
  if (options.disableCache) {
    env.FASTSH_NO_CACHE = "1";
  }
  const noBuiltin = options.noBuiltin.trim();
  if (noBuiltin.length > 0) {
    env.FASTSH_NO_BUILTIN = noBuiltin;
  }
  const fallbackEncoding = options.fallbackEncoding.trim();
  if (fallbackEncoding.length > 0) {
    env.FASTSH_FALLBACK_ENCODING = fallbackEncoding;
  }

  return {
    name: "fastsh",
    command: resolve(binaryPath),
    args,
    env,
  };
}

export class FastshManager {
  private readonly configPath: string;
  private readonly managedPath: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchFn: typeof fetch;
  private readonly execCommand: FastshExecFn;
  private readonly findInPath: (env: NodeJS.ProcessEnv) => string | null;
  private readonly versionTimeoutMs: number;
  private readonly doctorTimeoutMs: number;
  private readonly releaseFetchTimeoutMs: number;
  private readonly binaryDownloadTimeoutMs: number;
  private readonly updateCheckTimeoutMs: number;
  private readonly updateCheckCacheTtlMs: number;
  private readonly updateCheckFailureCooldownMs: number;
  private readonly now: () => number;

  private config: FastshConfig;
  private lastError: string | null = null;
  private installing = false;
  private installProgress: FastshInstallProgress | null = null;
  private installInFlight: Promise<FastshInstallResult> | null = null;
  private releaseCache: FastshReleaseCheckResult | null = null;
  private releaseCheckInFlight: Promise<FastshReleaseCheckResult> | null = null;
  private reloadHooks: FastshWorkerReloadHooks | null = null;

  constructor(options: FastshManagerOptions) {
    this.configPath = join(options.paths.dataDir, "fastsh-config.json");
    this.managedPath = resolve(join(options.paths.annaHome, "bin", "fastsh.exe"));
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.env = options.env ?? process.env;
    this.fetchFn = options.fetchFn ?? fetch;
    this.execCommand = options.execCommand ?? defaultExecCommand;
    this.findInPath = options.findInPath ?? defaultFindInPath;
    this.versionTimeoutMs = options.versionTimeoutMs ?? DEFAULT_VERSION_TIMEOUT_MS;
    this.doctorTimeoutMs = options.doctorTimeoutMs ?? DEFAULT_DOCTOR_TIMEOUT_MS;
    this.releaseFetchTimeoutMs = normalizePositiveTimeout(
      options.releaseFetchTimeoutMs,
      DEFAULT_RELEASE_FETCH_TIMEOUT_MS,
    );
    this.binaryDownloadTimeoutMs = normalizePositiveTimeout(
      options.binaryDownloadTimeoutMs,
      DEFAULT_BINARY_DOWNLOAD_TIMEOUT_MS,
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
    this.config = this.loadConfig();
  }

  public setWorkerReloadHooks(hooks: FastshWorkerReloadHooks | null): void {
    this.reloadHooks = hooks;
  }

  public isSupported(): boolean {
    return this.platform === "win32";
  }

  public getConfig(): FastshConfig {
    return {
      ...this.config,
      extraArgs: [...this.config.extraArgs],
    };
  }

  public getManagedPath(): string {
    return this.managedPath;
  }

  public resolveBinarySync(): ResolvedBinary {
    if (!this.isSupported()) {
      return { installed: false, source: "none", binaryPath: null };
    }

    // 1. Configured custom binaryPath
    if (this.config.binaryPath && isExistingFile(this.config.binaryPath)) {
      return {
        installed: true,
        source: "custom",
        binaryPath: resolve(this.config.binaryPath),
      };
    }

    // 2. ANNA-managed ~/.anna/bin/fastsh.exe
    if (isExistingFile(this.managedPath)) {
      return {
        installed: true,
        source: "managed",
        binaryPath: this.managedPath,
      };
    }

    // 3. %LOCALAPPDATA%\fastsh\fastsh.exe
    const localAppData = this.env.LOCALAPPDATA?.trim();
    if (localAppData) {
      const candidate = join(localAppData, "fastsh", "fastsh.exe");
      if (isExistingFile(candidate)) {
        return {
          installed: true,
          source: "localappdata",
          binaryPath: resolve(candidate),
        };
      }
    }

    // 4. fastsh.exe on PATH
    const fromPath = this.findInPath(this.env);
    if (fromPath && isExistingFile(fromPath)) {
      return {
        installed: true,
        source: "path",
        binaryPath: resolve(fromPath),
      };
    }

    return { installed: false, source: "none", binaryPath: null };
  }

  /** Computes the current stable short fingerprint of the active FastSH MCP configuration. */
  public getConfigHashSync(): string {
    const resolved = this.resolveBinarySync();
    return computeFastshConfigHash({
      supported: this.isSupported(),
      enabled: this.config.enabled,
      installed: resolved.installed,
      binaryPath: resolved.binaryPath,
      options: this.config,
    });
  }

  /**
   * Resolves the stdio MCP specification for a Project Worker when FastSH is supported,
   * enabled, and installed. Always reads the latest config & binary resolution live.
   */
  public resolveWorkerMcpServer(workerCwd: string): FastshStdioMcpServerSpec | null {
    if (!this.isSupported() || !this.config.enabled) {
      return null;
    }
    const resolved = this.resolveBinarySync();
    if (!resolved.installed || !resolved.binaryPath) {
      return null;
    }
    return buildFastshWorkerMcpSpec(resolved.binaryPath, workerCwd, this.config);
  }

  private isReleaseCacheFresh(cache: FastshReleaseCheckResult, nowMs: number): boolean {
    const ttl = cache.succeeded
      ? this.updateCheckCacheTtlMs
      : this.updateCheckFailureCooldownMs;
    return nowMs - cache.checkedAt < ttl;
  }

  private recordReleaseCache(entry: FastshReleaseCheckResult): FastshReleaseCheckResult {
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

  private isGithubRateLimitStatus(status: number): boolean {
    return status === 403 || status === 429;
  }

  private async fetchLatestReleaseViaWebRedirect(
    assetName: string,
    timeoutMs: number,
    timeoutMsg: string,
    networkErrPrefix: string,
  ): Promise<ResolvedFastshReleaseMeta> {
    const { response } = await this.fetchWithTimeout(
      FASTSH_WEB_LATEST_RELEASE_URL,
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
      extractReleaseTagFromLocation(location) ??
      extractReleaseTagFromLocation(response.url);

    if (!releaseTag) {
      if (response.status >= 400) {
        throw new Error(`HTTP ${response.status}`);
      }
      throw new Error("未从 GitHub 重定向响应头解析到有效版本标签");
    }

    const latestVersion = parseFastshVersion(releaseTag);
    if (!latestVersion) {
      throw new Error(`无法解析 FastSH 版本标签 "${releaseTag}"`);
    }

    return {
      releaseTag,
      latestVersion,
      releaseUrl: buildFastshReleasePageUrl(releaseTag),
      binaryDownloadUrl: buildFastshReleaseDownloadUrl(releaseTag, assetName),
      checksumDownloadUrl: buildFastshReleaseDownloadUrl(releaseTag, FASTSH_CHECKSUMS_ASSET_NAME),
      binarySize: null,
      fromWebFallback: true,
    };
  }

  private async resolveLatestReleaseMeta(
    assetName: string,
    timeoutMs: number,
    timeoutMsg: string,
    networkErrPrefix: string,
  ): Promise<ResolvedFastshReleaseMeta> {
    const { response, signal } = await this.fetchWithTimeout(
      FASTSH_LATEST_RELEASE_URL,
      {
        headers: this.buildGithubApiHeaders(),
      },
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
      const latestVersion = parseFastshVersion(releaseTag);
      if (!latestVersion) {
        throw new Error("FastSH latest release payload is missing a valid version tag");
      }
      const assets = Array.isArray(payload.assets) ? payload.assets : [];
      const binaryAsset = assets.find((a) => a.name === assetName);
      const checksumAsset = assets.find((a) => a.name === FASTSH_CHECKSUMS_ASSET_NAME);
      const binarySize =
        typeof binaryAsset?.size === "number" &&
        Number.isFinite(binaryAsset.size) &&
        binaryAsset.size > 0
          ? Math.floor(binaryAsset.size)
          : null;
      const htmlUrl =
        typeof payload.html_url === "string" && payload.html_url.trim()
          ? payload.html_url.trim()
          : buildFastshReleasePageUrl(releaseTag);

      return {
        releaseTag,
        latestVersion,
        releaseUrl: htmlUrl,
        binaryDownloadUrl: binaryAsset?.browser_download_url ?? null,
        checksumDownloadUrl: checksumAsset?.browser_download_url ?? null,
        binarySize,
        fromWebFallback: false,
      };
    }

    if (this.isGithubRateLimitStatus(response.status)) {
      try {
        return await this.fetchLatestReleaseViaWebRedirect(
          assetName,
          timeoutMs,
          timeoutMsg,
          networkErrPrefix,
        );
      } catch (fallbackErr) {
        const detail = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        throw new Error(
          `GitHub Releases returned HTTP ${response.status}（可能是网络受限或 GitHub 匿名限流），且页面重定向回退失败：${detail}`,
        );
      }
    }

    throw new Error(`GitHub Releases returned HTTP ${response.status}`);
  }

  /**
   * Queries the official GitHub Releases API for the latest FastSH version with in-memory TTL
   * caching, single-flight deduplication, optional GITHUB_TOKEN/GH_TOKEN auth, and automatic
   * web-redirect fallback when GitHub API returns HTTP 403/429 rate-limit responses. Never throws.
   */
  public async checkLatestRelease(forceRefresh = false): Promise<FastshReleaseCheckResult> {
    const nowMs = this.now();
    if (!forceRefresh && this.releaseCache && this.isReleaseCacheFresh(this.releaseCache, nowMs)) {
      return { ...this.releaseCache };
    }
    if (!forceRefresh && this.releaseCheckInFlight) {
      return { ...(await this.releaseCheckInFlight) };
    }

    const assetName = selectFastshAssetName(this.arch);
    const timeoutMsg = `检查 FastSH 官方最新版本超时（超过 ${formatTimeoutLabel(this.updateCheckTimeoutMs)}）`;
    const task = (async (): Promise<FastshReleaseCheckResult> => {
      try {
        const meta = await this.resolveLatestReleaseMeta(
          assetName,
          this.updateCheckTimeoutMs,
          timeoutMsg,
          "检查 FastSH 官方最新版本失败（网络错误）",
        );
        return this.recordReleaseCache({
          latestVersion: meta.latestVersion,
          releaseTag: meta.releaseTag,
          releaseUrl: meta.releaseUrl,
          downloadUrl:
            meta.binaryDownloadUrl ??
            buildFastshReleaseDownloadUrl(meta.releaseTag, assetName),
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

  private async probeInstalledVersion(
    binaryPath: string,
  ): Promise<{ version: string | null; error: string | null }> {
    try {
      const res = await this.execCommand(binaryPath, ["--version"], this.versionTimeoutMs);
      if (res.timedOut) {
        return {
          version: null,
          error: `fastsh --version timed out after ${this.versionTimeoutMs}ms`,
        };
      }
      if (res.exitCode === 0) {
        return {
          version: parseFastshVersion(res.stdout || res.stderr),
          error: null,
        };
      }
      return {
        version: null,
        error: (res.stderr || res.stdout || `exit code ${res.exitCode}`).trim(),
      };
    } catch (err) {
      return {
        version: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async getStatus(options?: FastshGetStatusOptions): Promise<FastshStatus> {
    return await this.buildStatus(undefined, options);
  }

  private async buildStatus(
    reloadSummary?: FastshWorkerReloadSummary,
    options?: FastshGetStatusOptions,
  ): Promise<FastshStatus> {
    const supported = this.isSupported();
    const resolved = this.resolveBinarySync();
    const configHash = computeFastshConfigHash({
      supported,
      enabled: this.config.enabled,
      installed: resolved.installed,
      binaryPath: resolved.binaryPath,
      options: this.config,
    });
    const pendingRunningWorkers =
      reloadSummary?.pendingRunningWorkers ??
      this.reloadHooks?.getPendingRunningWorkersCount(configHash) ??
      0;

    const baseFields = {
      preset: this.config.preset,
      fenceToWorktree: this.config.fenceToWorktree,
      maxOutputBytes: this.config.maxOutputBytes,
      disableCache: this.config.disableCache,
      noBuiltin: this.config.noBuiltin,
      fallbackEncoding: this.config.fallbackEncoding,
      extraArgs: [...this.config.extraArgs],
      configHash,
      pendingRunningWorkers,
      installing: this.installing,
      installProgress: this.getInstallProgressSnapshot(),
      ...(reloadSummary !== undefined
        ? { reloadedIdleWorkers: reloadSummary.reloadedIdleWorkers }
        : {}),
    };

    if (!supported) {
      return {
        supported: false,
        enabled: this.config.enabled,
        installed: false,
        source: "none",
        binaryPath: null,
        version: null,
        latestVersion: null,
        releaseUrl: null,
        updateAvailable: false,
        updateLabel: null,
        checkedAt: null,
        checkError: null,
        managedPath: this.managedPath,
        customBinaryPath: this.config.binaryPath,
        ...baseFields,
        lastError: this.lastError,
      };
    }

    const forceRefresh = options?.forceRefresh === true;
    const shouldCheckUpdate =
      !this.installing &&
      (forceRefresh ||
        (options?.checkUpdate !== undefined ? options.checkUpdate : resolved.installed));

    const versionPromise =
      resolved.installed && resolved.binaryPath
        ? this.probeInstalledVersion(resolved.binaryPath)
        : Promise.resolve<{ version: string | null; error: string | null }>({
            version: null,
            error: null,
          });

    const releasePromise = shouldCheckUpdate
      ? this.checkLatestRelease(forceRefresh)
      : Promise.resolve(this.releaseCache ? { ...this.releaseCache } : null);

    const [versionResult, releaseInfo] = await Promise.all([versionPromise, releasePromise]);
    const version = versionResult.version;
    const probeError = versionResult.error ?? this.lastError;

    const latestVersion = releaseInfo?.latestVersion ?? null;
    const releaseUrl = releaseInfo?.releaseUrl ?? null;
    const checkedAt = releaseInfo?.checkedAt ?? null;
    const checkError = releaseInfo?.error ?? null;
    const updateAvailable =
      resolved.installed && isFastshVersionNewer(version, latestVersion);
    const updateLabel = updateAvailable
      ? formatFastshUpdateLabel(version, latestVersion)
      : null;

    return {
      supported: true,
      enabled: this.config.enabled,
      installed: resolved.installed,
      source: resolved.source,
      binaryPath: resolved.binaryPath,
      version,
      latestVersion,
      releaseUrl,
      updateAvailable,
      updateLabel,
      checkedAt,
      checkError,
      managedPath: this.managedPath,
      customBinaryPath: this.config.binaryPath,
      ...baseFields,
      lastError: probeError ?? null,
    };
  }

  public async setConfig(patch: FastshSetConfigPatch): Promise<FastshStatus> {
    const prevHash = this.getConfigHashSync();

    if (patch.resetDefaults === true) {
      Object.assign(this.config, cloneFastshPreset(DEFAULT_FASTSH_PRESET));
    } else if (isBuiltinPreset(patch.preset)) {
      Object.assign(this.config, cloneFastshPreset(patch.preset));
    }

    if (typeof patch.enabled === "boolean") {
      this.config.enabled = patch.enabled;
    }
    if (patch.binaryPath !== undefined) {
      const cleaned = typeof patch.binaryPath === "string" ? patch.binaryPath.trim() : "";
      this.config.binaryPath = cleaned.length > 0 ? cleaned : null;
    }
    if (typeof patch.fenceToWorktree === "boolean") {
      this.config.fenceToWorktree = patch.fenceToWorktree;
    }
    if (typeof patch.maxOutputBytes === "number") {
      this.config.maxOutputBytes = normalizeMaxOutputBytes(
        patch.maxOutputBytes,
        this.config.maxOutputBytes,
      );
    }
    if (typeof patch.disableCache === "boolean") {
      this.config.disableCache = patch.disableCache;
    }
    if (typeof patch.noBuiltin === "string") {
      this.config.noBuiltin = patch.noBuiltin.trim();
    }
    if (typeof patch.fallbackEncoding === "string") {
      this.config.fallbackEncoding = patch.fallbackEncoding.trim();
    }
    if (Array.isArray(patch.extraArgs)) {
      this.config.extraArgs = normalizeExtraArgs(patch.extraArgs);
    }

    this.config.preset = inferFastshPreset(this.config);
    this.lastError = null;
    this.saveConfig();

    const nextHash = this.getConfigHashSync();
    const reloadSummary = await this.reconcileIfHashChanged(prevHash, nextHash);
    return await this.buildStatus(reloadSummary, { checkUpdate: false });
  }

  public async install(options?: FastshInstallOptions): Promise<FastshInstallResult> {
    if (!this.isSupported()) {
      const msg = "FastSH installation is only supported on Windows.";
      this.lastError = msg;
      throw new Error(msg);
    }
    if (this.installInFlight) {
      return await this.installInFlight;
    }
    this.installing = true;
    this.installInFlight = this.performInstall(options).finally(() => {
      this.installing = false;
      this.installProgress = null;
      this.installInFlight = null;
    });
    return await this.installInFlight;
  }

  public async update(options?: FastshUpdateOptions): Promise<FastshUpdateResult> {
    if (!this.isSupported()) {
      const msg = "FastSH update is only supported on Windows.";
      this.lastError = msg;
      throw new Error(msg);
    }
    const beforeResolved = this.resolveBinarySync();
    const previousVersion =
      beforeResolved.installed && beforeResolved.binaryPath
        ? (await this.probeInstalledVersion(beforeResolved.binaryPath)).version
        : null;

    if (this.installInFlight) {
      const inFlightResult = await this.installInFlight;
      return {
        ...inFlightResult,
        previousVersion,
      };
    }

    this.installing = true;
    this.installInFlight = this.performInstall({
      autoEnable: options?.autoEnable,
      clearCustomBinaryPath: true,
      isUpdate: true,
    }).finally(() => {
      this.installing = false;
      this.installProgress = null;
      this.installInFlight = null;
    });
    const result = await this.installInFlight;
    return {
      ...result,
      previousVersion,
    };
  }

  private getInstallProgressSnapshot(): FastshInstallProgress | null {
    return this.installProgress ? { ...this.installProgress } : null;
  }

  private setInstallProgress(progress: FastshInstallProgress): void {
    this.installProgress = { ...progress };
  }

  private formatTimeoutMessage(stage: FastshInstallStage, assetName: string): string {
    if (stage === "fetching_release") {
      return `获取 FastSH 最新版本信息超时（超过 ${formatTimeoutLabel(this.releaseFetchTimeoutMs)}），请检查网络连接或代理设置。`;
    }
    if (stage === "downloading_checksum") {
      return `下载 FastSH 校验文件（${FASTSH_CHECKSUMS_ASSET_NAME}）超时（超过 ${formatTimeoutLabel(this.releaseFetchTimeoutMs)}），请检查网络连接或代理设置。`;
    }
    return `下载 FastSH 二进制文件（${assetName}）超时（超过 ${formatTimeoutLabel(this.binaryDownloadTimeoutMs)}），请检查网络连接或代理设置。`;
  }

  private async raceWithAbort<T>(
    promise: Promise<T>,
    signal: AbortSignal,
    timeoutMessage: string,
    onAbort?: () => void,
  ): Promise<T> {
    if (signal.aborted) {
      onAbort?.();
      throw new Error(timeoutMessage);
    }
    let onSignalAbort: (() => void) | null = null;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onSignalAbort = () => {
        reject(new Error(timeoutMessage));
        onAbort?.();
      };
      signal.addEventListener("abort", onSignalAbort, { once: true });
    });
    promise.catch(() => {});
    try {
      return await Promise.race([promise, abortPromise]);
    } finally {
      if (onSignalAbort) {
        signal.removeEventListener("abort", onSignalAbort);
      }
    }
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    timeoutMessage: string,
    networkErrorPrefix: string,
  ): Promise<{ response: Response; signal: AbortSignal }> {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await this.raceWithAbort(
        this.fetchFn(url, { ...init, signal }),
        signal,
        timeoutMessage,
      );
      return { response, signal };
    } catch (err) {
      if (err instanceof Error && err.message === timeoutMessage) {
        throw err;
      }
      if (isAbortOrTimeoutError(err, signal)) {
        throw new Error(timeoutMessage);
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`${networkErrorPrefix}：${detail}`);
    }
  }

  private async readResponseBodyWithTimeout<T>(
    readerPromise: Promise<T>,
    signal: AbortSignal,
    timeoutMessage: string,
    networkErrorPrefix: string,
  ): Promise<T> {
    try {
      return await this.raceWithAbort(readerPromise, signal, timeoutMessage);
    } catch (err) {
      if (err instanceof Error && err.message === timeoutMessage) {
        throw err;
      }
      if (isAbortOrTimeoutError(err, signal)) {
        throw new Error(timeoutMessage);
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`${networkErrorPrefix}：${detail}`);
    }
  }

  private async readBinaryWithProgress(
    res: Response,
    assetName: string,
    fallbackTotalBytes: number | null,
    startedAt: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const timeoutMessage = this.formatTimeoutMessage("downloading_binary", assetName);
    const networkErrorPrefix = `下载 FastSH 二进制文件（${assetName}）失败（网络错误）`;

    const headerLen = res.headers?.get?.("content-length") ?? null;
    const parsedHeaderLen = headerLen !== null ? Number(headerLen) : NaN;
    const totalBytes =
      Number.isFinite(parsedHeaderLen) && parsedHeaderLen > 0
        ? Math.floor(parsedHeaderLen)
        : fallbackTotalBytes;

    this.setInstallProgress({
      stage: "downloading_binary",
      downloadedBytes: 0,
      totalBytes,
      message: formatBinaryDownloadMessage(assetName, 0, totalBytes),
      startedAt,
    });

    const reader = res.body?.getReader?.();
    if (!reader) {
      const buf = await this.readResponseBodyWithTimeout(
        res.arrayBuffer(),
        signal,
        timeoutMessage,
        networkErrorPrefix,
      );
      const bytes = new Uint8Array(buf);
      const resolvedTotal = totalBytes ?? (bytes.byteLength > 0 ? bytes.byteLength : null);
      this.setInstallProgress({
        stage: "downloading_binary",
        downloadedBytes: bytes.byteLength,
        totalBytes: resolvedTotal,
        message: formatBinaryDownloadMessage(assetName, bytes.byteLength, resolvedTotal),
        startedAt,
      });
      return bytes;
    }

    const chunks: Uint8Array[] = [];
    let downloadedBytes = 0;
    try {
      while (true) {
        let step: Awaited<ReturnType<typeof reader.read>>;
        try {
          step = await this.raceWithAbort(
            reader.read(),
            signal,
            timeoutMessage,
            () => {
              void reader.cancel().catch(() => {});
            },
          );
        } catch (err) {
          if (err instanceof Error && err.message === timeoutMessage) {
            throw err;
          }
          if (isAbortOrTimeoutError(err, signal)) {
            throw new Error(timeoutMessage);
          }
          const detail = err instanceof Error ? err.message : String(err);
          throw new Error(`${networkErrorPrefix}：${detail}`);
        }
        if (step.done) {
          if (signal.aborted) {
            throw new Error(timeoutMessage);
          }
          break;
        }
        const value = step.value;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          downloadedBytes += value.byteLength;
          this.setInstallProgress({
            stage: "downloading_binary",
            downloadedBytes,
            totalBytes,
            message: formatBinaryDownloadMessage(assetName, downloadedBytes, totalBytes),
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

  private async performInstall(
    options?: FastshInstallOptions & { clearCustomBinaryPath?: boolean; isUpdate?: boolean },
  ): Promise<FastshInstallResult> {
    const prevHash = this.getConfigHashSync();
    const assetName = selectFastshAssetName(this.arch);
    const startedAt = Date.now();
    let tmpPath: string | null = null;

    try {
      this.setInstallProgress({
        stage: "fetching_release",
        downloadedBytes: 0,
        totalBytes: null,
        message: "正在获取 FastSH 最新版本信息…",
        startedAt,
      });

      const releaseTimeoutMsg = this.formatTimeoutMessage("fetching_release", assetName);
      const releaseMeta = await this.resolveLatestReleaseMeta(
        assetName,
        this.releaseFetchTimeoutMs,
        releaseTimeoutMsg,
        "获取 FastSH 最新版本信息失败（网络错误）",
      );
      if (!releaseMeta.binaryDownloadUrl) {
        throw new Error(`FastSH release is missing expected asset "${assetName}".`);
      }
      if (!releaseMeta.checksumDownloadUrl) {
        throw new Error(`FastSH release is missing "${FASTSH_CHECKSUMS_ASSET_NAME}".`);
      }
      const release = {
        tag_name: releaseMeta.releaseTag,
        html_url: releaseMeta.releaseUrl,
      };
      const binaryAsset = {
        name: assetName,
        browser_download_url: releaseMeta.binaryDownloadUrl,
        size: releaseMeta.binarySize ?? undefined,
      };
      const checksumAsset = {
        name: FASTSH_CHECKSUMS_ASSET_NAME,
        browser_download_url: releaseMeta.checksumDownloadUrl,
      };

      this.setInstallProgress({
        stage: "downloading_checksum",
        downloadedBytes: 0,
        totalBytes: null,
        message: `正在下载校验文件 ${FASTSH_CHECKSUMS_ASSET_NAME}…`,
        startedAt,
      });

      const checksumTimeoutMsg = this.formatTimeoutMessage("downloading_checksum", assetName);
      const { response: checksumRes, signal: checksumSignal } = await this.fetchWithTimeout(
        checksumAsset.browser_download_url,
        {
          headers: { "User-Agent": "ANNA-Daemon" },
        },
        this.releaseFetchTimeoutMs,
        checksumTimeoutMsg,
        `下载 FastSH 校验文件（${FASTSH_CHECKSUMS_ASSET_NAME}）失败（网络错误）`,
      );
      if (!checksumRes.ok) {
        throw new Error(`Failed to download ${FASTSH_CHECKSUMS_ASSET_NAME} (HTTP ${checksumRes.status}).`);
      }
      const checksumText = await this.readResponseBodyWithTimeout(
        checksumRes.text(),
        checksumSignal,
        checksumTimeoutMsg,
        `下载 FastSH 校验文件（${FASTSH_CHECKSUMS_ASSET_NAME}）失败（网络错误）`,
      );
      const expectedSha256 = parseSha256Sums(checksumText, assetName);
      if (!expectedSha256) {
        throw new Error(`SHA-256 entry for "${assetName}" not found in ${FASTSH_CHECKSUMS_ASSET_NAME}.`);
      }

      const fallbackTotalBytes =
        typeof binaryAsset.size === "number" &&
        Number.isFinite(binaryAsset.size) &&
        binaryAsset.size > 0
          ? Math.floor(binaryAsset.size)
          : null;

      this.setInstallProgress({
        stage: "downloading_binary",
        downloadedBytes: 0,
        totalBytes: fallbackTotalBytes,
        message: formatBinaryDownloadMessage(assetName, 0, fallbackTotalBytes),
        startedAt,
      });

      const binaryTimeoutMsg = this.formatTimeoutMessage("downloading_binary", assetName);
      const { response: binaryRes, signal: binarySignal } = await this.fetchWithTimeout(
        binaryAsset.browser_download_url,
        {
          headers: { "User-Agent": "ANNA-Daemon" },
        },
        this.binaryDownloadTimeoutMs,
        binaryTimeoutMsg,
        `下载 FastSH 二进制文件（${assetName}）失败（网络错误）`,
      );
      if (!binaryRes.ok) {
        throw new Error(`Failed to download "${assetName}" (HTTP ${binaryRes.status}).`);
      }
      const bytes = await this.readBinaryWithProgress(
        binaryRes,
        assetName,
        fallbackTotalBytes,
        startedAt,
        binarySignal,
      );
      if (bytes.byteLength === 0) {
        throw new Error(`Downloaded "${assetName}" is empty.`);
      }

      this.setInstallProgress({
        stage: "verifying",
        downloadedBytes: bytes.byteLength,
        totalBytes: bytes.byteLength,
        message: "正在校验 SHA-256…",
        startedAt,
      });

      mkdirSync(dirname(this.managedPath), { recursive: true });
      tmpPath = join(
        dirname(this.managedPath),
        `fastsh-${randomBytes(6).toString("hex")}.tmp`,
      );
      writeFileSync(tmpPath, bytes);

      const actualSha256 = computeSha256Hex(bytes);
      if (actualSha256 !== expectedSha256) {
        this.safeRemove(tmpPath);
        tmpPath = null;
        throw new Error(
          `SHA-256 mismatch for "${assetName}": expected ${expectedSha256}, got ${actualSha256}.`,
        );
      }

      this.setInstallProgress({
        stage: "installing",
        downloadedBytes: bytes.byteLength,
        totalBytes: bytes.byteLength,
        message: options?.isUpdate ? "正在更新 fastsh.exe…" : "正在安装 fastsh.exe…",
        startedAt,
      });

      // Atomic replace on the same filesystem directory (with Windows in-use .exe rename-aside fallback)
      this.replaceManagedBinaryAtomically(tmpPath);
      tmpPath = null;
      this.cleanupManagedTempFiles();

      let configChanged = false;
      if (options?.clearCustomBinaryPath && this.config.binaryPath !== null) {
        this.config.binaryPath = null;
        configChanged = true;
      }
      if (options?.autoEnable === true && !this.config.enabled) {
        this.config.enabled = true;
        configChanged = true;
      }
      if (configChanged) {
        this.saveConfig();
      }

      const releaseVersion = parseFastshVersion(release.tag_name ?? "");
      if (releaseVersion) {
        this.recordReleaseCache({
          latestVersion: releaseVersion,
          releaseTag: release.tag_name ?? null,
          releaseUrl: release.html_url ?? buildFastshReleasePageUrl(release.tag_name ?? ""),
          downloadUrl: binaryAsset.browser_download_url,
          checkedAt: this.now(),
          error: null,
          succeeded: true,
        });
      }

      this.lastError = null;
      const nextHash = this.getConfigHashSync();
      const reloadSummary = await this.reconcileIfHashChanged(prevHash, nextHash);
      this.installing = false;
      this.installProgress = null;
      const status = await this.buildStatus(reloadSummary, { checkUpdate: false });
      return {
        ok: true,
        installedPath: this.managedPath,
        version: status.version,
        sha256: actualSha256,
        assetName,
        releaseTag: release.tag_name ?? "",
        pendingRunningWorkers: reloadSummary.pendingRunningWorkers,
        reloadedIdleWorkers: reloadSummary.reloadedIdleWorkers,
        status,
      };
    } catch (err) {
      if (tmpPath) {
        this.safeRemove(tmpPath);
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      throw err;
    }
  }

  private replaceManagedBinaryAtomically(tmpPath: string): void {
    try {
      renameSync(tmpPath, this.managedPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const isLockError = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!isLockError || !existsSync(this.managedPath)) {
        throw err;
      }
      const backupPath = join(
        dirname(this.managedPath),
        `fastsh-${randomBytes(6).toString("hex")}.old`,
      );
      renameSync(this.managedPath, backupPath);
      try {
        renameSync(tmpPath, this.managedPath);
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

  private cleanupManagedTempFiles(): void {
    const binDir = dirname(this.managedPath);
    if (!existsSync(binDir)) return;
    try {
      for (const entry of readdirSync(binDir)) {
        if (/^fastsh-[0-9a-f]+\.(tmp|old)$/i.test(entry)) {
          this.safeRemove(join(binDir, entry));
        }
      }
    } catch {
      // ignore cleanup scan errors
    }
  }

  private removeEmptyManagedDir(): void {
    const binDir = dirname(this.managedPath);
    if (!existsSync(binDir)) return;
    try {
      if (readdirSync(binDir).length === 0) {
        rmdirSync(binDir);
      }
    } catch {
      // ignore if non-empty or locked
    }
  }

  public async uninstall(): Promise<FastshStatus> {
    if (this.installInFlight) {
      const msg = "Cannot uninstall FastSH while an installation or update is in progress.";
      this.lastError = msg;
      throw new Error(msg);
    }

    const prevHash = this.getConfigHashSync();

    // Disable FastSH and clear custom binary path first so Workers never spawn against a removed binary
    let configChanged = false;
    if (this.config.enabled) {
      this.config.enabled = false;
      configChanged = true;
    }
    if (this.config.binaryPath !== null) {
      this.config.binaryPath = null;
      configChanged = true;
    }
    if (configChanged) {
      this.saveConfig();
    }

    // Evict idle Workers BEFORE deleting fastsh.exe so Windows file locks are released
    const nextHash = this.getConfigHashSync();
    const reloadSummary = await this.reconcileIfHashChanged(prevHash, nextHash);

    if (existsSync(this.managedPath)) {
      try {
        rmSync(this.managedPath, { force: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = `Failed to remove managed fastsh.exe: ${msg}`;
        throw new Error(this.lastError);
      }
    }

    this.cleanupManagedTempFiles();
    this.removeEmptyManagedDir();
    this.lastError = null;

    return await this.buildStatus(reloadSummary, { checkUpdate: false });
  }

  public async reloadIdleWorkers(): Promise<FastshReloadIdleWorkersResult> {
    const configHash = this.getConfigHashSync();
    const summary = this.reloadHooks
      ? await this.reloadHooks.reconcileWorkers(configHash)
      : { pendingRunningWorkers: 0, reloadedIdleWorkers: 0 };
    return {
      configHash,
      ...summary,
    };
  }

  public async doctor(): Promise<FastshDoctorResult> {
    if (!this.isSupported()) {
      return {
        ok: false,
        exitCode: -1,
        output: "",
        binaryPath: null,
        error: "FastSH is only supported on Windows.",
      };
    }

    const resolved = this.resolveBinarySync();
    if (!resolved.installed || !resolved.binaryPath) {
      return {
        ok: false,
        exitCode: -1,
        output: "",
        binaryPath: null,
        error: "FastSH binary not found.",
      };
    }

    try {
      const res = await this.execCommand(
        resolved.binaryPath,
        ["doctor"],
        this.doctorTimeoutMs,
      );
      const combined = [res.stdout.trim(), res.stderr.trim()]
        .filter((s) => s.length > 0)
        .join("\n")
        .trim();
      const output =
        combined.length > MAX_DOCTOR_OUTPUT_CHARS
          ? `${combined.slice(0, MAX_DOCTOR_OUTPUT_CHARS - 20)}\n...[truncated]`
          : combined;

      if (res.timedOut) {
        const err = `fastsh doctor timed out after ${this.doctorTimeoutMs}ms`;
        return {
          ok: false,
          exitCode: -1,
          output,
          binaryPath: resolved.binaryPath,
          error: err,
        };
      }

      return {
        ok: res.exitCode === 0,
        exitCode: res.exitCode,
        output,
        binaryPath: resolved.binaryPath,
        error: res.exitCode === 0 ? null : `fastsh doctor exited with code ${res.exitCode}`,
      };
    } catch (err) {
      return {
        ok: false,
        exitCode: -1,
        output: "",
        binaryPath: resolved.binaryPath,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async reconcileIfHashChanged(
    prevHash: string,
    nextHash: string,
  ): Promise<FastshWorkerReloadSummary> {
    if (!this.reloadHooks) {
      return { pendingRunningWorkers: 0, reloadedIdleWorkers: 0 };
    }
    if (prevHash !== nextHash) {
      return await this.reloadHooks.reconcileWorkers(nextHash);
    }
    return {
      pendingRunningWorkers: this.reloadHooks.getPendingRunningWorkersCount(nextHash),
      reloadedIdleWorkers: 0,
    };
  }

  private safeRemove(filePath: string): void {
    try {
      rmSync(filePath, { force: true });
    } catch {
      // ignore cleanup errors
    }
  }

  private loadConfig(): FastshConfig {
    const defaults = cloneFastshPreset(DEFAULT_FASTSH_PRESET);
    if (existsSync(this.configPath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.configPath, "utf8")) as Partial<FastshConfig>;
        const binaryPath =
          typeof parsed.binaryPath === "string" && parsed.binaryPath.trim().length > 0
            ? parsed.binaryPath.trim()
            : null;
        const runtime: FastshRuntimeOptions = {
          fenceToWorktree:
            typeof parsed.fenceToWorktree === "boolean"
              ? parsed.fenceToWorktree
              : defaults.fenceToWorktree,
          maxOutputBytes: normalizeMaxOutputBytes(parsed.maxOutputBytes, defaults.maxOutputBytes),
          disableCache:
            typeof parsed.disableCache === "boolean"
              ? parsed.disableCache
              : defaults.disableCache,
          noBuiltin:
            typeof parsed.noBuiltin === "string" ? parsed.noBuiltin.trim() : defaults.noBuiltin,
          fallbackEncoding:
            typeof parsed.fallbackEncoding === "string"
              ? parsed.fallbackEncoding.trim()
              : defaults.fallbackEncoding,
          extraArgs:
            parsed.extraArgs !== undefined
              ? normalizeExtraArgs(parsed.extraArgs)
              : [...defaults.extraArgs],
        };
        return {
          enabled: Boolean(parsed.enabled),
          binaryPath,
          preset: inferFastshPreset(runtime),
          ...runtime,
        };
      } catch {
        // Fall through to defaults if config file is corrupt
      }
    }
    return {
      enabled: false,
      binaryPath: null,
      preset: DEFAULT_FASTSH_PRESET,
      ...defaults,
    };
  }

  private saveConfig(): void {
    mkdirSync(dirname(this.configPath), { recursive: true });
    writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), "utf8");
  }
}
