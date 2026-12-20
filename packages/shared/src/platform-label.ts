export const WINDOWS_11_MIN_BUILD = 22000;

export interface PlatformLabelInput {
  /** Runtime OS identifier from the UI host (e.g. nsh `platform.os`: "windows" | "macos" | "linux"). */
  os: string;
  /** Runtime OS version string from the UI host (e.g. "10.0", "15.1", "0.0"). */
  version?: string | null;
  /** Runtime CPU architecture from the UI host (e.g. "x86_64", "aarch64", "x64", "arm64"). */
  arch?: string | null;
  /** Host OS platform reported by `annad` (e.g. `os.platform()`: "win32", "darwin", "linux"). */
  daemonOsPlatform?: string | null;
  /** Host OS kernel release reported by `annad` (e.g. `os.release()`: "10.0.26100"). */
  daemonOsRelease?: string | null;
  /** Host CPU architecture reported by `annad` (e.g. `os.arch()`: "x64", "arm64"). */
  daemonOsArch?: string | null;
}

export interface ParsedVersionParts {
  major: number;
  minor?: number;
  build?: number;
}

/** Normalize OS names across nsh (`"windows"` / `"macos"`) and Node/Bun (`"win32"` / `"darwin"`). */
export function normalizeOsFamily(raw: string | null | undefined): string {
  const clean = (raw ?? "").trim().toLowerCase();
  if (clean === "win32" || clean === "windows") return "windows";
  if (clean === "darwin" || clean === "macos") return "macos";
  if (clean === "linux") return "linux";
  if (clean === "ios") return "ios";
  if (clean === "android") return "android";
  if (clean === "web") return "web";
  return clean;
}

/** Normalize CPU architecture identifiers across Rust/nsh (`x86_64`/`aarch64`) and Node/Bun (`x64`/`arm64`). */
export function normalizeCpuArch(raw: string | null | undefined): string | null {
  const clean = (raw ?? "").trim().toLowerCase();
  if (!clean) return null;
  if (clean === "x86_64" || clean === "x64" || clean === "amd64") return "x64";
  if (clean === "aarch64" || clean === "arm64") return "arm64";
  if (clean === "x86" || clean === "ia32" || clean === "i386" || clean === "i686") return "x86";
  return clean;
}

/** Parse numeric `major[.minor[.build]]` version segments, returning `null` for empty or `"0.0"`. */
export function parseVersionParts(raw: string | null | undefined): ParsedVersionParts | null {
  const clean = (raw ?? "").trim();
  if (!clean || clean === "0.0" || clean === "0") return null;
  const match = clean.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return null;
  const major = Number.parseInt(match[1]!, 10);
  const minor = match[2] !== undefined ? Number.parseInt(match[2], 10) : undefined;
  const build = match[3] !== undefined ? Number.parseInt(match[3], 10) : undefined;
  if (!Number.isFinite(major)) return null;
  if (major === 0 && (minor === undefined || minor === 0) && (build === undefined || build === 0)) {
    return null;
  }
  return { major, minor, build };
}

function formatWindowsLabel(ver: ParsedVersionParts | null): string {
  if (!ver) return "Windows";
  if (ver.major > 10) {
    return `Windows ${ver.major}`;
  }
  if (ver.major === 10) {
    // Windows 11 shares NT kernel major/minor 10.0 with build >= 22000.
    // When only "10.0" is known (no build number), never misreport Windows 11 as "Windows 10" or "Windows 10.0".
    if (ver.build !== undefined) {
      return ver.build >= WINDOWS_11_MIN_BUILD ? "Windows 11" : "Windows 10";
    }
    return "Windows";
  }
  if (ver.major === 6) {
    if (ver.minor === 3) return "Windows 8.1";
    if (ver.minor === 2) return "Windows 8";
    if (ver.minor === 1) return "Windows 7";
  }
  return ver.minor !== undefined ? `Windows ${ver.major}.${ver.minor}` : `Windows ${ver.major}`;
}

/**
 * Format a human-readable platform label for the About page.
 *
 * - Distinguishes Windows 11 (`major === 10 && build >= 22000`) from Windows 10 (`build < 22000`).
 * - Falls back to `annad`'s `os.release()` when the UI runtime only exposes `"10.0"` without a build number.
 * - Appends normalized architecture when available (e.g. `Windows 11 (x64)`).
 */
export function formatPlatformLabel(input: PlatformLabelInput): string {
  const osFamily = normalizeOsFamily(input.os);
  const daemonMatchesOs =
    !input.daemonOsPlatform || normalizeOsFamily(input.daemonOsPlatform) === osFamily;
  const arch = normalizeCpuArch((daemonMatchesOs ? input.daemonOsArch : null) || input.arch);

  const withArch = (label: string): string => (arch ? `${label} (${arch})` : label);

  if (osFamily === "windows") {
    const clientVer = parseVersionParts(input.version);
    const daemonVer = daemonMatchesOs ? parseVersionParts(input.daemonOsRelease) : null;
    const effectiveVer =
      clientVer?.build !== undefined
        ? clientVer
        : daemonVer?.build !== undefined
          ? daemonVer
          : (clientVer ?? daemonVer);
    return withArch(formatWindowsLabel(effectiveVer));
  }

  const osLabel =
    osFamily === "macos"
      ? "macOS"
      : osFamily === "linux"
        ? "Linux"
        : osFamily === "ios"
          ? "iOS"
          : osFamily === "android"
            ? "Android"
            : osFamily === "web"
              ? "Web"
              : (input.os || "Unknown").trim();

  const cleanClientVer = (input.version ?? "").trim();
  const hasClientVer = Boolean(cleanClientVer && cleanClientVer !== "0.0");

  if (osFamily === "macos") {
    // Prefer client marketing version (e.g. 15.1) over Darwin kernel release (e.g. 24.1.0).
    return withArch(hasClientVer ? `${osLabel} ${cleanClientVer}` : osLabel);
  }

  const cleanDaemonVer = daemonMatchesOs ? (input.daemonOsRelease ?? "").trim() : "";
  const effectiveVer = hasClientVer
    ? cleanClientVer
    : cleanDaemonVer && cleanDaemonVer !== "0.0"
      ? cleanDaemonVer
      : "";

  return withArch(effectiveVer ? `${osLabel} ${effectiveVer}` : osLabel);
}
