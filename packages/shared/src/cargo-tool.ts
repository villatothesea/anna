export const HUACNLEE_CARGO_REPO_URL = "https://github.com/huacnlee/cargo";
export const HUACNLEE_CARGO_RELEASES_URL = "https://github.com/huacnlee/cargo/releases";

export type CargoToolInstallStage =
  | "fetching_release"
  | "downloading_checksum"
  | "downloading_archive"
  | "verifying"
  | "extracting"
  | "installing";

export interface CargoToolInstallProgress {
  stage: CargoToolInstallStage;
  downloadedBytes?: number;
  totalBytes?: number | null;
  message?: string;
  startedAt?: number;
}

export interface CargoToolStatus {
  supported: boolean;
  enabled: boolean;
  installed: boolean;
  /** Optional custom `CARGO_HOME` directory for `huacnlee/cargo` shared `$CARGO_HOME/targets/` cache (`null` = system default `~/.cargo`). */
  cargoHomeDir: string | null;
  /** Effective `$CARGO_HOME/targets` directory path (custom `cargoHomeDir/targets` or system default `~/.cargo/targets`). */
  effectiveTargetsDir?: string | null;
  /** Real filesystem target resolved via `fs.realpathSync` when `effectiveTargetsDir` (or its parent) is a symlink / NTFS Junction; `null` when unresolved. */
  resolvedTargetsDir?: string | null;
  binaryPath: string | null;
  managedPath: string;
  managedDir: string;
  /** Installed release version (e.g. `"0.103.0-3"`), or `null` when uninstalled/unknown. */
  version: string | null;
  /** Raw first line of `cargo --version` from the managed binary, when runnable. */
  rawVersionOutput?: string | null;
  /** Latest official GitHub release version (e.g. `"0.103.0-3"`), or `null` when unknown. */
  latestVersion: string | null;
  /** Official GitHub release page URL for the detected latest version, or `null` when unknown. */
  releaseUrl?: string | null;
  /** Official GitHub repository URL (`https://github.com/huacnlee/cargo`). */
  repoUrl: string;
  /** True iff installed and official `latestVersion` is strictly newer than installed `version`. */
  updateAvailable: boolean;
  /** Human-readable upgrade label when `updateAvailable` is true (e.g. `"v0.103.0-2 → v0.103.0-3"`), else `null`. */
  updateLabel: string | null;
  /** Epoch ms timestamp of the most recent official release check attempt, or `null` if unchecked. */
  checkedAt: number | null;
  /** Non-fatal error from the most recent official release check, or `null` when healthy / unchecked. */
  checkError?: string | null;
  installing?: boolean;
  installProgress?: CargoToolInstallProgress | null;
  lastError?: string | null;
}

export interface CargoToolGetStatusParams {
  /** Bypass in-memory official release cache and fetch the latest GitHub release immediately. */
  forceRefresh?: boolean;
  /** Explicitly enable/disable official release lookup during this status call. */
  checkUpdate?: boolean;
}

export interface CargoToolSetConfigPatch {
  enabled?: boolean;
  /** Custom `CARGO_HOME` path; empty string or `null` resets to system default (`~/.cargo`). */
  cargoHomeDir?: string | null;
}

export interface CargoToolInstallResult {
  ok: boolean;
  installedPath: string;
  version: string | null;
  sha256: string;
  assetName: string;
  releaseTag: string;
  status: CargoToolStatus;
}

export interface CargoToolUpdateResult extends CargoToolInstallResult {
  previousVersion: string | null;
}

export interface CargoToolTargetSpec {
  target: string;
  ext: ".zip" | ".tar.gz";
  binaryName: "cargo.exe" | "cargo";
}

/**
 * Resolves the official `huacnlee/cargo` release target triple & archive extension for `(platform, arch)`.
 * Returns `null` for unsupported platforms/architectures.
 */
export function resolveCargoToolTarget(
  platform: string,
  arch: string,
): CargoToolTargetSpec | null {
  const p = platform.toLowerCase();
  const a = arch.toLowerCase();
  if (p === "win32") {
    if (a === "x64" || a === "x86_64") {
      return { target: "x86_64-pc-windows-msvc", ext: ".zip", binaryName: "cargo.exe" };
    }
    return null;
  }
  if (p === "darwin") {
    if (a === "arm64" || a === "aarch64") {
      return { target: "aarch64-apple-darwin", ext: ".tar.gz", binaryName: "cargo" };
    }
    if (a === "x64" || a === "x86_64") {
      return { target: "x86_64-apple-darwin", ext: ".tar.gz", binaryName: "cargo" };
    }
    return null;
  }
  if (p === "linux") {
    if (a === "x64" || a === "x86_64") {
      return { target: "x86_64-unknown-linux-gnu", ext: ".tar.gz", binaryName: "cargo" };
    }
    if (a === "arm64" || a === "aarch64") {
      return { target: "aarch64-unknown-linux-gnu", ext: ".tar.gz", binaryName: "cargo" };
    }
    return null;
  }
  return null;
}

/**
 * Constructs the canonical `huacnlee/cargo` archive asset name (e.g. `cargo-0.103.0-3-x86_64-pc-windows-msvc.zip`).
 */
export function selectCargoToolAssetName(
  platform: string,
  arch: string,
  versionOrTag: string,
): string | null {
  const spec = resolveCargoToolTarget(platform, arch);
  if (!spec) return null;
  const cleanVer = versionOrTag.trim().replace(/^v/i, "");
  if (!cleanVer) return null;
  return `cargo-${cleanVer}-${spec.target}${spec.ext}`;
}

interface ParsedCargoVersion {
  major: number;
  minor: number;
  patch: number;
  /** Numeric post-release patch revision (e.g. `3` for `v0.103.0-3`; `0` for `v0.103.0`). */
  revision: number;
  extra: string;
}

/** Extracts normalized version token (without leading `v`, e.g. `"0.103.0-3"`) from raw tag or output. */
export function extractCargoToolVersion(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = raw.trim().match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
  return match?.[1] ?? null;
}

function parseCargoToolVersion(raw: string): ParsedCargoVersion | null {
  const norm = extractCargoToolVersion(raw);
  if (!norm) return null;
  const dashIdx = norm.indexOf("-");
  const core = dashIdx >= 0 ? norm.slice(0, dashIdx) : norm;
  const suffix = dashIdx >= 0 ? norm.slice(dashIdx + 1) : "";
  const parts = core.split(".");
  if (parts.length !== 3) return null;
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  const patch = Number(parts[2]);
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) {
    return null;
  }
  if (/^\d+$/.test(suffix)) {
    return { major, minor, patch, revision: Number(suffix), extra: "" };
  }
  return { major, minor, patch, revision: 0, extra: suffix };
}

/**
 * Compares two `huacnlee/cargo` release versions (`-1` if `a < b`, `0` if equal, `1` if `a > b`).
 * Treats numeric `-N` suffixes (e.g. `0.103.0-3`) as post-release revisions (`0.103.0-3 > 0.103.0-2 > 0.103.0`).
 */
export function compareCargoToolVersion(a: string, b: string): number | null {
  const pa = parseCargoToolVersion(a);
  const pb = parseCargoToolVersion(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  if (pa.revision !== pb.revision) return pa.revision < pb.revision ? -1 : 1;
  if (pa.extra === pb.extra) return 0;
  if (!pa.extra) return 1;
  if (!pb.extra) return -1;
  return pa.extra < pb.extra ? -1 : 1;
}

export function isCargoToolVersionNewer(
  installed: string | null | undefined,
  latest: string | null | undefined,
): boolean {
  if (!installed || !latest) return false;
  const cmp = compareCargoToolVersion(latest, installed);
  return cmp !== null && cmp > 0;
}

export function formatCargoToolUpdateLabel(
  installed: string | null | undefined,
  latest: string | null | undefined,
): string | null {
  if (!isCargoToolVersionNewer(installed, latest)) return null;
  const from = extractCargoToolVersion(installed);
  const to = extractCargoToolVersion(latest);
  if (!from || !to) return null;
  return `v${from} → v${to}`;
}
