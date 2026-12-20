import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";
import { dirname, join, resolve } from "node:path";

export const MOBILE_APK_DOWNLOAD_URL = "/api/mobile/ANNA-Mobile.apk" as const;
export const MOBILE_WEB_BUNDLE_URL = "/api/mobile/web-bundle.zip" as const;
export const MOBILE_WEB_BUNDLE_FILE_NAME = "web-bundle.zip";
/** Default raw bytes per `mobile.readWebBundleChunk` (~341 KiB base64 on the wire). */
export const WEB_BUNDLE_CHUNK_DEFAULT_BYTES = 256 * 1024;
/** Hard ceiling per chunk, keeps relay / E2EE frames small. */
export const WEB_BUNDLE_CHUNK_MAX_BYTES = 512 * 1024;

export interface MobileApkCandidate {
  apkPath: string;
  versionJsonPath?: string;
}

export interface MobileApkResolverOptions {
  /** Workspace / repo root used to build default APK search paths. */
  repoRoot: string;
  /** Optional explicit candidate list overriding the default priority order (useful for tests). */
  candidates?: MobileApkCandidate[];
  /** Optional override path to `apps/mobile-demo/package.json` for fallback version lookup. */
  mobilePackageJsonPath?: string;
}

export interface MobileApkVersionAvailable {
  available: true;
  version: string;
  versionCode: number;
  buildTime: string;
  notes: string;
  apkUrl: typeof MOBILE_APK_DOWNLOAD_URL;
  sha256: string;
  sizeBytes: number;
}

export interface MobileApkVersionUnavailable {
  available: false;
  error: string;
}

export type MobileApkVersionResponse =
  | MobileApkVersionAvailable
  | MobileApkVersionUnavailable;

/** Front-end hot-update (秒更) bundle fields; present only when `web-bundle.zip` exists. */
export interface MobileWebBundleFields {
  webBundleVersion: string;
  webBundleSha256: string;
  webBundleSize: number;
  webBundleUrl: typeof MOBILE_WEB_BUNDLE_URL;
  /** Lowest native `versionCode` able to run this bundle (from version.json); clients gate on it. */
  minNativeVersionCode?: number;
  /** Bundle build time (ISO) from version.json, when recorded. */
  webBundleBuiltAt?: string;
}

/** Payload of `GET /api/mobile/version` and WS RPC `mobile.getVersion` (identical JSON). */
export type MobileVersionResponse = MobileApkVersionResponse & Partial<MobileWebBundleFields>;

export interface ResolvedMobileWebBundleFile {
  zipPath: string;
  versionJsonPath: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface MobileWebBundleChunkParams {
  offset: number;
  length?: number;
}

export interface MobileWebBundleChunkResult {
  chunkBase64: string;
  offset: number;
  bytesRead: number;
  totalSize: number;
  sha256: string;
  version: string;
  eof: boolean;
}

export interface ResolvedMobileApkFile {
  apkPath: string;
  versionJsonPath: string;
  sizeBytes: number;
  mtimeMs: number;
}

interface RawVersionJson {
  version?: unknown;
  webBundleVersion?: unknown;
  webBundle?: unknown;
  minNativeVersionCode?: unknown;
  webBundleBuiltAt?: unknown;
  versionCode?: unknown;
  buildTime?: unknown;
  notes?: unknown;
}

interface CachedHashEntry {
  key: string;
  sha256: string;
}

const sha256Cache = new Map<string, CachedHashEntry>();

function isExistingFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function buildDefaultMobileApkCandidates(repoRoot: string): MobileApkCandidate[] {
  const root = resolve(repoRoot);
  return [
    {
      apkPath: join(root, "dist", "mobile", "ANNA-Mobile.apk"),
      versionJsonPath: join(root, "dist", "mobile", "version.json"),
    },
    {
      apkPath: join(root, "apps", "mobile-demo", "dist-apk", "ANNA-Mobile.apk"),
      versionJsonPath: join(root, "apps", "mobile-demo", "dist-apk", "version.json"),
    },
    {
      apkPath: join(
        root,
        "apps",
        "mobile-demo",
        "android",
        "app",
        "build",
        "outputs",
        "apk",
        "release",
        "app-release.apk",
      ),
      versionJsonPath: join(
        root,
        "apps",
        "mobile-demo",
        "android",
        "app",
        "build",
        "outputs",
        "apk",
        "release",
        "version.json",
      ),
    },
    {
      apkPath: join(
        root,
        "apps",
        "mobile-demo",
        "android",
        "app",
        "build",
        "outputs",
        "apk",
        "debug",
        "app-debug.apk",
      ),
      versionJsonPath: join(
        root,
        "apps",
        "mobile-demo",
        "android",
        "app",
        "build",
        "outputs",
        "apk",
        "debug",
        "version.json",
      ),
    },
  ];
}

function candidatesInDir(dir: string): MobileApkCandidate {
  const root = resolve(dir);
  return {
    apkPath: join(root, "ANNA-Mobile.apk"),
    versionJsonPath: join(root, "version.json"),
  };
}

function normalizeCandidateKey(apkPath: string): string {
  const abs = resolve(apkPath);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

export interface MobileApkSearchContext {
  /** Directory of the running daemon module (`import.meta.dir`); `<install>/nsh` in the portable build. */
  runtimeDir: string;
  /** Explicit APK directory override (`ANNA_MOBILE_APK_DIR`); highest priority when set. */
  envApkDir?: string | null;
  /** Process working directory (defaults to `process.cwd()`). */
  cwd?: string | null;
  /** Dev-mode repo root; defaults to `<runtimeDir>/../../../..` (source layout `packages/daemon/src/server`). */
  devRepoRoot?: string | null;
  /** Last-resort repo roots (portable build-meta `sourceRepoPath`, managed ANNA projects), in priority order. */
  fallbackRepoRoots?: string[];
}

/**
 * Builds the de-duplicated APK search chain covering portable and dev layouts:
 *   a. `ANNA_MOBILE_APK_DIR`
 *   b. portable root `<runtimeDir>/../dist/mobile`, `<runtimeDir>/../mobile`, `<runtimeDir>/mobile`
 *   c. `<cwd>/dist/mobile`
 *   d. dev repo root default candidates
 *   e. fallback repo roots (`<root>/dist/mobile`)
 */
export function buildMobileApkSearchCandidates(
  ctx: MobileApkSearchContext,
): MobileApkCandidate[] {
  const runtimeDir = resolve(ctx.runtimeDir);
  const portableRoot = resolve(runtimeDir, "..");
  const devRepoRoot = resolve(ctx.devRepoRoot ?? resolve(runtimeDir, "../../../.."));
  const cwd = ctx.cwd ?? process.cwd();

  const ordered: MobileApkCandidate[] = [];
  const envDir = ctx.envApkDir?.trim();
  if (envDir) ordered.push(candidatesInDir(envDir));
  ordered.push(
    candidatesInDir(join(portableRoot, "dist", "mobile")),
    candidatesInDir(join(portableRoot, "mobile")),
    candidatesInDir(join(runtimeDir, "mobile")),
  );
  if (cwd) ordered.push(candidatesInDir(join(resolve(cwd), "dist", "mobile")));
  ordered.push(...buildDefaultMobileApkCandidates(devRepoRoot));
  for (const root of ctx.fallbackRepoRoots ?? []) {
    if (!root) continue;
    ordered.push(candidatesInDir(join(resolve(root), "dist", "mobile")));
  }

  const seen = new Set<string>();
  return ordered.filter((candidate) => {
    const key = normalizeCandidateKey(candidate.apkPath);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Picks the repo root used for the `apps/mobile-demo/package.json` version fallback. */
export function pickMobileRepoRoot(roots: Array<string | null | undefined>, fallback: string): string {
  for (const root of roots) {
    if (!root) continue;
    if (isExistingFile(join(root, "apps", "mobile-demo", "package.json"))) {
      return resolve(root);
    }
  }
  return resolve(fallback);
}

export function resolveMobileApkFile(
  options: MobileApkResolverOptions,
): ResolvedMobileApkFile | null {
  const candidates =
    options.candidates ?? buildDefaultMobileApkCandidates(options.repoRoot);

  for (const candidate of candidates) {
    const apkPath = resolve(candidate.apkPath);
    if (!isExistingFile(apkPath)) continue;
    try {
      const stat = statSync(apkPath);
      if (!stat.isFile()) continue;
      return {
        apkPath,
        versionJsonPath: resolve(
          candidate.versionJsonPath ?? join(dirname(apkPath), "version.json"),
        ),
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
      };
    } catch {
      // ignore unreadable candidate and continue fallback chain
    }
  }
  return null;
}

/** sha256 of a file, cached per path and invalidated whenever size or mtime changes. */
function computeFileSha256Cached(filePath: string, sizeBytes: number, mtimeMs: number): string {
  const cacheKey = `${sizeBytes}:${mtimeMs}`;
  const cached = sha256Cache.get(filePath);
  if (cached && cached.key === cacheKey) {
    return cached.sha256;
  }
  const bytes = readFileSync(filePath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  sha256Cache.set(filePath, { key: cacheKey, sha256 });
  return sha256;
}

function readFallbackPackageVersion(options: MobileApkResolverOptions): string {
  const pkgPath = resolve(
    options.mobilePackageJsonPath ??
      join(options.repoRoot, "apps", "mobile-demo", "package.json"),
  );
  if (!isExistingFile(pkgPath)) return "0.0.0";
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // ignore malformed package.json
  }
  return "0.0.0";
}

function readVersionJson(versionJsonPath: string): RawVersionJson | null {
  if (!isExistingFile(versionJsonPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(versionJsonPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as RawVersionJson;
    }
  } catch {
    // ignore malformed version.json and fall back to file metadata
  }
  return null;
}

export function resolveMobileApkVersion(
  options: MobileApkResolverOptions,
): MobileApkVersionResponse {
  const file = resolveMobileApkFile(options);
  if (!file) {
    return { available: false, error: "APK not built yet" };
  }

  const meta = readVersionJson(file.versionJsonPath);
  const version =
    typeof meta?.version === "string" && meta.version.trim().length > 0
      ? meta.version.trim()
      : readFallbackPackageVersion(options);

  const rawCode = meta?.versionCode;
  const versionCode =
    typeof rawCode === "number" && Number.isFinite(rawCode) && rawCode > 0
      ? Math.floor(rawCode)
      : Math.max(1, Math.floor(file.mtimeMs / 1000));

  const buildTime =
    typeof meta?.buildTime === "string" && meta.buildTime.trim().length > 0
      ? meta.buildTime.trim()
      : new Date(file.mtimeMs).toISOString();

  const notes = typeof meta?.notes === "string" ? meta.notes : "";
  const sha256 = computeFileSha256Cached(file.apkPath, file.sizeBytes, file.mtimeMs);

  return {
    available: true,
    version,
    versionCode,
    buildTime,
    notes,
    apkUrl: MOBILE_APK_DOWNLOAD_URL,
    sha256,
    sizeBytes: file.sizeBytes,
  };
}

/**
 * Resolves `web-bundle.zip` along the same candidate chain as the APK (each candidate's directory,
 * i.e. `dist/mobile/` in source and portable layouts), independently of whether an APK exists there.
 */
export function resolveMobileWebBundleFile(
  options: MobileApkResolverOptions,
): ResolvedMobileWebBundleFile | null {
  const candidates =
    options.candidates ?? buildDefaultMobileApkCandidates(options.repoRoot);
  for (const candidate of candidates) {
    const dir = dirname(resolve(candidate.apkPath));
    const zipPath = join(dir, MOBILE_WEB_BUNDLE_FILE_NAME);
    try {
      if (!isExistingFile(zipPath)) continue;
      const stat = statSync(zipPath);
      return {
        zipPath,
        versionJsonPath: resolve(candidate.versionJsonPath ?? join(dir, "version.json")),
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
      };
    } catch {
      // ignore unreadable candidate and continue fallback chain
    }
  }
  return null;
}

/**
 * Web bundle version: `version.json` `webBundleVersion` → `webBundle.version` → `version`,
 * else a content-derived `sha-<12 hex>` so a bare zip still gets a stable identity.
 */
function resolveWebBundleVersion(meta: RawVersionJson | null, sha256: string): string {
  const nested =
    meta?.webBundle && typeof meta.webBundle === "object" && !Array.isArray(meta.webBundle)
      ? (meta.webBundle as { version?: unknown }).version
      : undefined;
  for (const value of [meta?.webBundleVersion, nested, meta?.version]) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return `sha-${sha256.slice(0, 12)}`;
}

export interface WebBundleIdentity {
  file: ResolvedMobileWebBundleFile;
  sha256: string;
  version: string;
  minNativeVersionCode?: number;
  builtAt?: string;
}

export function describeWebBundle(file: ResolvedMobileWebBundleFile): WebBundleIdentity {
  const sha256 = computeFileSha256Cached(file.zipPath, file.sizeBytes, file.mtimeMs);
  const meta = readVersionJson(file.versionJsonPath);
  const rawMin = meta?.minNativeVersionCode;
  const minNativeVersionCode =
    typeof rawMin === "number" && Number.isFinite(rawMin) && rawMin > 0 ? Math.floor(rawMin) : undefined;
  const builtAt =
    typeof meta?.webBundleBuiltAt === "string" && meta.webBundleBuiltAt.trim() ? meta.webBundleBuiltAt.trim() : undefined;
  return {
    file,
    sha256,
    version: resolveWebBundleVersion(meta, sha256),
    ...(minNativeVersionCode !== undefined ? { minNativeVersionCode } : {}),
    ...(builtAt ? { builtAt } : {}),
  };
}

export interface MobileOtaSyncResult {
  synced: boolean;
  sourceDir: string | null;
  targetDir: string;
  reason: string;
  sourceBuiltAt?: string;
  targetBuiltAt?: string;
}

function parseIsoTimestampMs(raw: unknown): number | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? ms : null;
}

function readRawJsonObject(filePath: string): Record<string, unknown> | null {
  if (!isExistingFile(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed version.json
  }
  return null;
}

function atomicWriteCopyFile(srcPath: string, dstPath: string): void {
  const tmpPath = `${dstPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    copyFileSync(srcPath, tmpPath);
    renameSync(tmpPath, dstPath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

function atomicWriteJsonFile(dstPath: string, payload: Record<string, unknown>): void {
  const tmpPath = `${dstPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tmpPath, dstPath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

/**
 * Resolves the active runtime `dist/mobile` directory that needs to stay synced with
 * source-repo `mobile-ota` builds:
 * - explicit `explicitMobileApkDir` or `ANNA_MOBILE_APK_DIR` override
 * - portable installation layout (`<install>/nsh/annad.js` -> `<install>/dist/mobile`)
 * Returns `null` in standard source dev mode (where daemon already serves from repo `dist/mobile`).
 */
export function resolveRunningMobileApkDir(ctx: {
  runtimeDir: string;
  explicitMobileApkDir?: string | null;
  envApkDir?: string | null;
}): string | null {
  const explicit = ctx.explicitMobileApkDir?.trim();
  if (explicit) return resolve(explicit);
  const envDir = ctx.envApkDir?.trim();
  if (envDir) return resolve(envDir);

  const runtimeDir = resolve(ctx.runtimeDir);
  const portableRoot = resolve(runtimeDir, "..");
  const portableMobileDir = join(portableRoot, "dist", "mobile");
  const isPortableLayout =
    existsSync(portableMobileDir) ||
    isExistingFile(join(runtimeDir, "build-meta.json")) ||
    isExistingFile(join(portableRoot, "ANNA.exe"));
  return isPortableLayout ? portableMobileDir : null;
}

const OTA_VERSION_KEYS = [
  "webBundleVersion",
  "webBundle",
  "webBundleBuiltAt",
  "webBundleSha256",
  "webBundleSize",
  "minNativeVersionCode",
] as const;

function mergeOtaVersionJson(
  targetRaw: Record<string, unknown> | null,
  sourceRaw: Record<string, unknown>,
): Record<string, unknown> {
  if (!targetRaw) {
    return { ...sourceRaw };
  }
  const merged: Record<string, unknown> = { ...targetRaw };
  for (const key of OTA_VERSION_KEYS) {
    if (key in sourceRaw && sourceRaw[key] !== undefined) {
      merged[key] = sourceRaw[key];
    }
  }
  // Never overwrite existing native APK fields (`version`, `versionCode`, `buildTime`, `notes`) during OTA-only sync;
  // only backfill them when absent on target.
  for (const key of ["version", "versionCode", "buildTime", "notes"] as const) {
    if (!(key in merged) && key in sourceRaw && sourceRaw[key] !== undefined) {
      merged[key] = sourceRaw[key];
    }
  }
  return merged;
}

/**
 * Compares candidate source `dist/mobile` directories against the running `targetDir`
 * (`mobileApkDir`) by `version.json`'s `webBundleBuiltAt`. When a source directory has a newer
 * `webBundleBuiltAt` (and a valid non-empty `web-bundle.zip`), atomically syncs `web-bundle.zip`
 * first and then merged `version.json` into `targetDir` (preserving any APK-only fields on target).
 */
export function syncMobileOtaToDir(input: {
  sourceDirs: string[];
  targetDir: string;
}): MobileOtaSyncResult {
  const targetDir = resolve(input.targetDir);
  const targetKey = normalizeCandidateKey(targetDir);
  const targetVersionPath = join(targetDir, "version.json");
  const targetZipPath = join(targetDir, MOBILE_WEB_BUNDLE_FILE_NAME);
  const targetRaw = readRawJsonObject(targetVersionPath);
  const targetBuiltAtRaw =
    typeof targetRaw?.webBundleBuiltAt === "string" && targetRaw.webBundleBuiltAt.trim()
      ? targetRaw.webBundleBuiltAt.trim()
      : undefined;
  const targetBuiltAtMs = parseIsoTimestampMs(targetBuiltAtRaw);
  const targetHasZip = isExistingFile(targetZipPath) && statSync(targetZipPath).size > 0;

  let bestSource: {
    dir: string;
    zipPath: string;
    raw: Record<string, unknown>;
    builtAt: string;
    builtAtMs: number;
  } | null = null;

  const seenSources = new Set<string>();
  for (const rawDir of input.sourceDirs) {
    if (!rawDir || !rawDir.trim()) continue;
    const srcDir = resolve(rawDir);
    const srcKey = normalizeCandidateKey(srcDir);
    if (srcKey === targetKey || seenSources.has(srcKey)) continue;
    seenSources.add(srcKey);

    const srcVersionPath = join(srcDir, "version.json");
    const srcZipPath = join(srcDir, MOBILE_WEB_BUNDLE_FILE_NAME);
    if (!isExistingFile(srcVersionPath) || !isExistingFile(srcZipPath)) continue;
    try {
      if (statSync(srcZipPath).size <= 0) continue;
    } catch {
      continue;
    }

    const srcRaw = readRawJsonObject(srcVersionPath);
    if (!srcRaw) continue;
    const srcBuiltAt =
      typeof srcRaw.webBundleBuiltAt === "string" && srcRaw.webBundleBuiltAt.trim()
        ? srcRaw.webBundleBuiltAt.trim()
        : "";
    const srcBuiltAtMs = parseIsoTimestampMs(srcBuiltAt);
    if (srcBuiltAtMs === null) continue;

    if (!bestSource || srcBuiltAtMs > bestSource.builtAtMs) {
      bestSource = {
        dir: srcDir,
        zipPath: srcZipPath,
        raw: srcRaw,
        builtAt: srcBuiltAt,
        builtAtMs: srcBuiltAtMs,
      };
    }
  }

  if (!bestSource) {
    return {
      synced: false,
      sourceDir: null,
      targetDir,
      reason: "no_eligible_source",
      ...(targetBuiltAtRaw ? { targetBuiltAt: targetBuiltAtRaw } : {}),
    };
  }

  const isNewer =
    targetBuiltAtMs === null
      ? !targetHasZip || bestSource.builtAtMs > 0
      : bestSource.builtAtMs > targetBuiltAtMs;

  if (!isNewer && targetHasZip) {
    return {
      synced: false,
      sourceDir: null,
      targetDir,
      reason: "up_to_date",
      sourceBuiltAt: bestSource.builtAt,
      ...(targetBuiltAtRaw ? { targetBuiltAt: targetBuiltAtRaw } : {}),
    };
  }

  mkdirSync(targetDir, { recursive: true });
  // Write web-bundle.zip BEFORE version.json so mobile clients never observe new metadata before the zip is ready.
  atomicWriteCopyFile(bestSource.zipPath, targetZipPath);
  const mergedVersion = mergeOtaVersionJson(targetRaw, bestSource.raw);
  atomicWriteJsonFile(targetVersionPath, mergedVersion);
  sha256Cache.delete(resolve(targetZipPath));

  return {
    synced: true,
    sourceDir: bestSource.dir,
    targetDir,
    reason: targetBuiltAtMs === null ? "target_missing_ota" : "newer_web_bundle_built_at",
    sourceBuiltAt: bestSource.builtAt,
    ...(targetBuiltAtRaw ? { targetBuiltAt: targetBuiltAtRaw } : {}),
  };
}

/**
 * Full mobile update descriptor shared by `GET /api/mobile/version` and `mobile.getVersion`:
 * the APK OTA fields plus, when `web-bundle.zip` exists, the hot-update bundle fields.
 * A missing / unreadable bundle never fails the APK check.
 */
export function resolveMobileVersionInfo(options: MobileApkResolverOptions): MobileVersionResponse {
  const apk = resolveMobileApkVersion(options);
  let bundle: WebBundleIdentity | null = null;
  try {
    const file = resolveMobileWebBundleFile(options);
    bundle = file ? describeWebBundle(file) : null;
  } catch {
    bundle = null;
  }
  if (!bundle) return apk;
  return {
    ...apk,
    webBundleVersion: bundle.version,
    webBundleSha256: bundle.sha256,
    webBundleSize: bundle.file.sizeBytes,
    webBundleUrl: MOBILE_WEB_BUNDLE_URL,
    ...(bundle.minNativeVersionCode !== undefined ? { minNativeVersionCode: bundle.minNativeVersionCode } : {}),
    ...(bundle.builtAt ? { webBundleBuiltAt: bundle.builtAt } : {}),
  };
}

/**
 * Bounded chunked read of `web-bundle.zip` for `mobile.readWebBundleChunk` (relay-safe transport).
 * Every chunk carries the whole-file `sha256` / `version` so clients can detect a bundle swapped
 * mid-download and restart; `offset === totalSize` yields an empty `eof` chunk.
 */
export function readMobileWebBundleChunk(
  options: MobileApkResolverOptions,
  params: MobileWebBundleChunkParams,
): MobileWebBundleChunkResult {
  const offset = params.offset;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new AnnaRpcError("INVALID_PARAMS", "offset must be a non-negative integer", JSON_RPC_ERRORS.INVALID_PARAMS);
  }
  const requested = params.length ?? WEB_BUNDLE_CHUNK_DEFAULT_BYTES;
  if (!Number.isSafeInteger(requested) || requested <= 0) {
    throw new AnnaRpcError("INVALID_PARAMS", "length must be a positive integer", JSON_RPC_ERRORS.INVALID_PARAMS);
  }
  const length = Math.min(requested, WEB_BUNDLE_CHUNK_MAX_BYTES);

  const file = resolveMobileWebBundleFile(options);
  if (!file) {
    throw new AnnaRpcError("NOT_FOUND", "Web bundle not built yet", JSON_RPC_ERRORS.NOT_FOUND, {
      code: "WEB_BUNDLE_NOT_FOUND",
    });
  }
  const { sha256, version } = describeWebBundle(file);
  const totalSize = file.sizeBytes;
  if (offset > totalSize) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `offset ${offset} is beyond web bundle size ${totalSize}`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
      { code: "WEB_BUNDLE_OFFSET_OUT_OF_RANGE", totalSize },
    );
  }

  const want = Math.min(length, totalSize - offset);
  const buf = Buffer.alloc(want);
  let bytesRead = 0;
  if (want > 0) {
    const fd = openSync(file.zipPath, "r");
    try {
      while (bytesRead < want) {
        const n = readSync(fd, buf, bytesRead, want - bytesRead, offset + bytesRead);
        if (n <= 0) break;
        bytesRead += n;
      }
    } finally {
      closeSync(fd);
    }
  }
  return {
    chunkBase64: buf.subarray(0, bytesRead).toString("base64"),
    offset,
    bytesRead,
    totalSize,
    sha256,
    version,
    eof: offset + bytesRead >= totalSize,
  };
}
