export type FastshBinarySource = "custom" | "managed" | "localappdata" | "path" | "none";

export type FastshBuiltinPresetId = "standard" | "large-output" | "unlimited";
export type FastshPresetId = FastshBuiltinPresetId | "custom";

export interface FastshRuntimeOptions {
  /** Lock FastSH root/file ops to the Worker worktree via `--root <cwd>` & `FASTSH_ROOT`. */
  fenceToWorktree: boolean;
  /** Max output bytes per command (`0` = unlimited). Injected as `FASTSH_MAX_OUTPUT_BYTES`. */
  maxOutputBytes: number;
  /** When true, injects `FASTSH_NO_CACHE="1"`. */
  disableCache: boolean;
  /** Comma-separated builtins to disable (e.g. `"awk,jq"`). Injected as `FASTSH_NO_BUILTIN` when non-empty. */
  noBuiltin: string;
  /** Fallback encoding (e.g. `"cp936"`, `"none"`). Injected as `FASTSH_FALLBACK_ENCODING` when non-empty. */
  fallbackEncoding: string;
  /** Extra CLI arguments appended after `mcp` (and `--root <cwd>` when fenced). */
  extraArgs: string[];
}

export const DEFAULT_FASTSH_PRESET: FastshBuiltinPresetId = "standard";

export const FASTSH_PRESETS: Record<FastshBuiltinPresetId, Readonly<FastshRuntimeOptions>> = {
  standard: {
    fenceToWorktree: true,
    maxOutputBytes: 8800,
    disableCache: false,
    noBuiltin: "",
    fallbackEncoding: "",
    extraArgs: [],
  },
  "large-output": {
    fenceToWorktree: true,
    maxOutputBytes: 32768,
    disableCache: false,
    noBuiltin: "",
    fallbackEncoding: "",
    extraArgs: [],
  },
  unlimited: {
    fenceToWorktree: true,
    maxOutputBytes: 0,
    disableCache: false,
    noBuiltin: "",
    fallbackEncoding: "",
    extraArgs: [],
  },
};

export const DEFAULT_FASTSH_RUNTIME_OPTIONS: Readonly<FastshRuntimeOptions> = FASTSH_PRESETS.standard;

export interface FastshConfig extends FastshRuntimeOptions {
  enabled: boolean;
  binaryPath: string | null;
  preset: FastshPresetId;
}

export interface FastshWorkerReloadSummary {
  /** Currently running Workers that will reload FastSH MCP after their active turn finishes. */
  pendingRunningWorkers: number;
  /** Idle (waiting/review) warm Worker processes gracefully evicted so their next turn resumes with updated MCP. */
  reloadedIdleWorkers: number;
}

export type FastshInstallStage =
  | "fetching_release"
  | "downloading_checksum"
  | "downloading_binary"
  | "verifying"
  | "installing";

export interface FastshInstallProgress {
  stage: FastshInstallStage;
  downloadedBytes?: number;
  totalBytes?: number | null;
  message?: string;
  startedAt?: number;
}

export interface FastshStatus extends FastshRuntimeOptions {
  supported: boolean;
  enabled: boolean;
  installed: boolean;
  source: FastshBinarySource;
  binaryPath: string | null;
  version: string | null;
  /** Latest official FastSH release version (normalized SemVer, e.g. `"1.2.0"`), or `null` when unknown. */
  latestVersion: string | null;
  /** Official GitHub release page URL for the detected latest version, or `null` when unknown. */
  releaseUrl?: string | null;
  /** True iff FastSH is installed and official `latestVersion` is strictly newer than local `version`. */
  updateAvailable: boolean;
  /** Human-readable upgrade label when `updateAvailable` is true (e.g. `"v0.9.0 → v1.0.0"`), else `null`. */
  updateLabel: string | null;
  /** Epoch ms timestamp of the most recent official release check attempt, or `null` if unchecked. */
  checkedAt: number | null;
  /** Non-fatal error from the most recent official release check, or `null` when healthy / unchecked. */
  checkError?: string | null;
  managedPath: string;
  customBinaryPath: string | null;
  preset: FastshPresetId;
  /** Stable short fingerprint of the effective FastSH MCP config (fixed hash when inactive/uninstalled). */
  configHash: string;
  pendingRunningWorkers: number;
  reloadedIdleWorkers?: number;
  installing?: boolean;
  installProgress?: FastshInstallProgress | null;
  lastError?: string | null;
}

export interface FastshGetStatusParams {
  /** Bypass in-memory official release cache and fetch the latest GitHub release immediately. */
  forceRefresh?: boolean;
  /** Explicitly enable/disable official release lookup during this status call. */
  checkUpdate?: boolean;
}

export interface FastshInstallResult extends FastshWorkerReloadSummary {
  ok: boolean;
  installedPath: string;
  version: string | null;
  sha256: string;
  assetName: string;
  releaseTag: string;
  status: FastshStatus;
}

export interface FastshUpdateResult extends FastshInstallResult {
  /** Local FastSH version detected prior to the update, or `null` if uninstalled/unknown. */
  previousVersion: string | null;
}

export interface FastshDoctorResult {
  ok: boolean;
  exitCode: number;
  output: string;
  binaryPath: string | null;
  error?: string | null;
}

export interface FastshReloadIdleWorkersResult extends FastshWorkerReloadSummary {
  configHash: string;
}

interface ParsedFastshSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

/** Extracts a normalized SemVer core/prerelease string (without leading `v`) from raw version text. */
export function extractFastshSemver(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = raw.trim().match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\b/);
  return match?.[1] ?? null;
}

function parseFastshSemver(raw: string): ParsedFastshSemver | null {
  const normalized = extractFastshSemver(raw);
  if (!normalized) return null;
  const noBuild = normalized.split("+", 1)[0] ?? normalized;
  const dashIdx = noBuild.indexOf("-");
  const core = dashIdx >= 0 ? noBuild.slice(0, dashIdx) : noBuild;
  const preRaw = dashIdx >= 0 ? noBuild.slice(dashIdx + 1) : "";
  const parts = core.split(".");
  if (parts.length !== 3) return null;
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  const patch = Number(parts[2]);
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) {
    return null;
  }
  const prerelease = preRaw ? preRaw.split(".").filter(Boolean) : [];
  return { major, minor, patch, prerelease };
}

/**
 * Compares two SemVer 2.0.0 strings (`-1` if `a < b`, `0` if equal, `1` if `a > b`).
 * Returns `null` if either argument does not contain a valid `X.Y.Z` SemVer token.
 */
export function compareFastshSemver(a: string, b: string): number | null {
  const pa = parseFastshSemver(a);
  const pb = parseFastshSemver(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const idA = aPre[i];
    const idB = bPre[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;

    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const nA = Number(idA);
      const nB = Number(idB);
      if (nA !== nB) return nA < nB ? -1 : 1;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else {
      return idA < idB ? -1 : 1;
    }
  }
  return 0;
}

/** Returns `true` iff both `installed` and `latest` are valid SemVer strings and `latest > installed`. */
export function isFastshVersionNewer(
  installed: string | null | undefined,
  latest: string | null | undefined,
): boolean {
  if (!installed || !latest) return false;
  const cmp = compareFastshSemver(latest, installed);
  return cmp !== null && cmp > 0;
}

/** Formats a concise upgrade badge label (e.g. `"v0.9.0 → v1.0.0"`) when an update is available, else `null`. */
export function formatFastshUpdateLabel(
  installed: string | null | undefined,
  latest: string | null | undefined,
): string | null {
  if (!isFastshVersionNewer(installed, latest)) return null;
  const from = extractFastshSemver(installed);
  const to = extractFastshSemver(latest);
  if (!from || !to) return null;
  return `v${from} → v${to}`;
}
