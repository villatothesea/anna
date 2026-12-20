import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { ReleaseProfileDTO } from "@anna/shared";
import {
  isPreviewReleaseProfile,
  normalizeRepoPath,
  sanitizeReleaseProfiles,
} from "@anna/shared";

const MAX_BUN_GLOB_CACHE = 256;
const bunGlobCache = new Map<string, Bun.Glob>();

function getCompiledBunGlob(normPattern: string): Bun.Glob {
  const cached = bunGlobCache.get(normPattern);
  if (cached) return cached;
  const glob = new Bun.Glob(normPattern);
  if (bunGlobCache.size >= MAX_BUN_GLOB_CACHE) {
    const first = bunGlobCache.keys().next().value;
    if (first !== undefined) bunGlobCache.delete(first);
  }
  bunGlobCache.set(normPattern, glob);
  return glob;
}

/**
 * High-speed repo-relative path matcher powered by precompiled `Bun.Glob`
 * (`~1.76ms` for 6,000 matches on Windows 11, zero external npm dependencies).
 */
export function matchWithBunGlob(filePath: string, pattern: string): boolean {
  const normFile = normalizeRepoPath(filePath);
  const normPattern = normalizeRepoPath(pattern);
  if (!normFile || !normPattern) return false;
  if (normPattern === "**" || normPattern === "**/*") return true;

  const glob = getCompiledBunGlob(normPattern);
  if (glob.match(normFile)) return true;

  // Root-level file compatibility for patterns like `**/*.test.*` matching `foo.test.ts`
  if (normPattern.startsWith("**/")) {
    const stripped = normPattern.slice(3);
    if (stripped && getCompiledBunGlob(stripped).match(normFile)) {
      return true;
    }
  }
  return false;
}

/**
 * 1 MiB chunked streaming SHA-256 file hasher.
 * Keeps `annad` heap spike `< 2 MiB` even when verifying `500 MiB+` `.dmg`/`.exe` installers
 * (strictly upholding `PrivWS <= 100 MiB` under `bun --smol`).
 */
export function sha256FileStreaming(filePath: string): { sha256: string; sizeBytes: number } {
  const CHUNK_BYTES = 1024 * 1024; // 1 MiB fixed buffer
  const fd = openSync(filePath, "r");
  try {
    const hasher = new Bun.CryptoHasher("sha256");
    const buf = new Uint8Array(CHUNK_BYTES);
    let totalBytes = 0;
    while (true) {
      const bytesRead = readSync(fd, buf, 0, CHUNK_BYTES, null);
      if (bytesRead <= 0) break;
      hasher.update(bytesRead === CHUNK_BYTES ? buf : buf.subarray(0, bytesRead));
      totalBytes += bytesRead;
    }
    return {
      sha256: hasher.digest("hex"),
      sizeBytes: totalBytes,
    };
  } finally {
    closeSync(fd);
  }
}

/**
 * Expands leading `~/` or `~\` to the user's home directory, honoring `annaHomeOverride` /
 * `process.env.ANNA_HOME` for `~/.anna/...` paths so isolated test environments work seamlessly.
 */
export function expandHomePath(rawPath: string, annaHomeOverride?: string | null): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return trimmed;
  const normPrefix = trimmed.replace(/\\/g, "/");
  if (normPrefix === "~/.anna" || normPrefix.startsWith("~/.anna/")) {
    const annaHome = annaHomeOverride ?? process.env.ANNA_HOME;
    if (annaHome && annaHome.trim()) {
      const rest = normPrefix.slice("~/.anna".length).replace(/^\/+/, "");
      return rest ? join(resolve(annaHome.trim()), rest) : resolve(annaHome.trim());
    }
  }
  if (trimmed === "~") {
    return process.env.USERPROFILE ?? homedir();
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const home = process.env.USERPROFILE ?? homedir();
    return join(home, trimmed.slice(2));
  }
  return trimmed;
}

function hasGlobMeta(p: string): boolean {
  return /[*?{\[]/.test(p);
}

/**
 * Resolves a single artifact specification (literal path, `~/` home path, directory, or glob pattern)
 * into concrete existing file or directory path(s). For globs matching multiple files, returns the
 * newest non-empty match (by mtime) first.
 */
export function resolveArtifactSpec(
  rootPath: string,
  rawSpec: string,
  annaHomeOverride?: string | null,
): { resolvedPath: string | null; isDirectory: boolean; matchedCount: number; expandedSpec: string } {
  const expanded = expandHomePath(rawSpec, annaHomeOverride);
  if (!expanded) {
    return { resolvedPath: null, isDirectory: false, matchedCount: 0, expandedSpec: expanded };
  }

  if (!hasGlobMeta(expanded)) {
    const absPath = isAbsolute(expanded) ? resolve(expanded) : resolve(rootPath, expanded);
    if (!existsSync(absPath)) {
      return { resolvedPath: null, isDirectory: false, matchedCount: 0, expandedSpec: absPath };
    }
    try {
      const st = statSync(absPath);
      return {
        resolvedPath: absPath,
        isDirectory: st.isDirectory(),
        matchedCount: 1,
        expandedSpec: absPath,
      };
    } catch {
      return { resolvedPath: null, isDirectory: false, matchedCount: 0, expandedSpec: absPath };
    }
  }

  // Glob pattern: scan from base directory (or repo root for relative patterns)
  const norm = expanded.replace(/\\/g, "/");
  let scanCwd = rootPath;
  let globPattern = norm;
  if (isAbsolute(expanded)) {
    // Split absolute path at first segment containing glob metacharacters
    const parts = norm.split("/");
    const firstGlobIdx = parts.findIndex((seg) => hasGlobMeta(seg));
    if (firstGlobIdx > 0) {
      scanCwd = parts.slice(0, firstGlobIdx).join("/") || "/";
      globPattern = parts.slice(firstGlobIdx).join("/");
    }
  } else {
    globPattern = normalizeRepoPath(norm);
  }

  if (!existsSync(scanCwd)) {
    return { resolvedPath: null, isDirectory: false, matchedCount: 0, expandedSpec: expanded };
  }

  try {
    const glob = new Bun.Glob(globPattern);
    const hits: Array<{ absPath: string; mtimeMs: number; size: number; isDirectory: boolean }> = [];
    for (const rel of glob.scanSync({ cwd: scanCwd, onlyFiles: false })) {
      const absPath = resolve(scanCwd, rel);
      try {
        const st = statSync(absPath);
        if (st.isFile() && st.size <= 0) continue;
        hits.push({ absPath, mtimeMs: st.mtimeMs, size: st.size, isDirectory: st.isDirectory() });
      } catch {
        // skip inaccessible
      }
    }
    if (hits.length === 0) {
      return { resolvedPath: null, isDirectory: false, matchedCount: 0, expandedSpec: expanded };
    }
    hits.sort((a, b) => b.mtimeMs - a.mtimeMs || b.size - a.size);
    const best = hits[0]!;
    return {
      resolvedPath: best.absPath,
      isDirectory: best.isDirectory,
      matchedCount: hits.length,
      expandedSpec: expanded,
    };
  } catch {
    return { resolvedPath: null, isDirectory: false, matchedCount: 0, expandedSpec: expanded };
  }
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function getNestedJsonValue(obj: Record<string, unknown>, fieldPath: string): unknown {
  let cursor: unknown = obj;
  for (const key of fieldPath.split(".").filter(Boolean)) {
    if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) return undefined;
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return cursor;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseVersionSourceSpec(
  rootPath: string | null | undefined,
  versionSource?: string | null,
  annaHomeOverride?: string | null,
): { absPath: string; fieldPath: string; rawRelFile: string } | null {
  if (!rootPath || !versionSource || !versionSource.trim()) return null;
  const spec = versionSource.trim();
  const hashIdx = spec.indexOf("#");
  const rawRelFile = (hashIdx >= 0 ? spec.slice(0, hashIdx) : spec).trim();
  const fieldPath = (hashIdx >= 0 ? spec.slice(hashIdx + 1) : "version").trim() || "version";
  if (!rawRelFile) return null;
  const expanded = expandHomePath(rawRelFile, annaHomeOverride);
  const absPath = isAbsolute(expanded) ? resolve(expanded) : resolve(rootPath, expanded);
  return { absPath, fieldPath, rawRelFile };
}

function isPathInsideDir(targetPath: string, baseDir: string): boolean {
  const normTarget = resolve(targetPath);
  const normBase = resolve(baseDir);
  const cmpTarget = process.platform === "win32" ? normTarget.toLowerCase() : normTarget;
  const cmpBase = process.platform === "win32" ? normBase.toLowerCase() : normBase;
  const baseWithSep = cmpBase.endsWith(sep) ? cmpBase : `${cmpBase}${sep}`;
  return cmpTarget === cmpBase || cmpTarget.startsWith(baseWithSep);
}

interface TomlVersionMatch {
  lineIndex: number;
  prefix: string;
  quote: string;
  value: string;
  suffix: string;
}

function isTomlDependencySection(section: string): boolean {
  if (!section) return false;
  return (
    section === "dependencies" ||
    section === "dev-dependencies" ||
    section === "build-dependencies" ||
    section.endsWith(".dependencies") ||
    section.endsWith(".dev-dependencies") ||
    section.endsWith(".build-dependencies")
  );
}

function findTomlVersionLine(lines: readonly string[], fieldPath: string): TomlVersionMatch | null {
  const segments = fieldPath.split(".").filter(Boolean);
  if (segments.length === 0) return null;
  const explicitSection =
    segments.length > 1 ? segments.slice(0, -1).join(".").toLowerCase() : null;
  const key = segments[segments.length - 1]!;
  const kvRe = new RegExp(`^(\\s*${escapeRegExp(key)}\\s*=\\s*)(["'])([^"'\\r\\n]+)\\2(.*)$`);
  const sectionRe = /^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/;

  let currentSection = "";
  let best: { priority: number; match: TomlVersionMatch } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[[")) {
      currentSection = "__array_table__";
      continue;
    }
    const secMatch = sectionRe.exec(line);
    if (secMatch?.[1]) {
      currentSection = secMatch[1].trim().toLowerCase();
      continue;
    }

    const kv = kvRe.exec(line);
    if (!kv) continue;

    if (explicitSection !== null) {
      if (currentSection !== explicitSection) continue;
      return {
        lineIndex: i,
        prefix: kv[1]!,
        quote: kv[2]!,
        value: kv[3]!.trim(),
        suffix: kv[4] ?? "",
      };
    }

    if (isTomlDependencySection(currentSection) || currentSection === "__array_table__") {
      continue;
    }
    const priority =
      currentSection === "package" ||
      currentSection === "project" ||
      currentSection === "workspace.package"
        ? 0
        : currentSection === ""
          ? 1
          : 2;
    if (!best || priority < best.priority) {
      best = {
        priority,
        match: {
          lineIndex: i,
          prefix: kv[1]!,
          quote: kv[2]!,
          value: kv[3]!.trim(),
          suffix: kv[4] ?? "",
        },
      };
      if (priority === 0) break;
    }
  }

  return best?.match ?? null;
}

function atomicWriteTextFile(absPath: string, content: string): void {
  const tmpPath = `${absPath}.anna-ver-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, absPath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

/**
 * Extracts a display version string from a `versionSource` spec (e.g. `apps/desktop/nsh.json#version`,
 * `dist/mobile/version.json#webBundleVersion`, `Cargo.toml#version`, `anna-plugin.json#version`).
 * Appends `(<versionCode>)` for JSON files declaring numeric `versionCode` alongside `version`.
 */
export function extractVersionFromSource(
  rootPath: string | null | undefined,
  versionSource?: string | null,
  annaHomeOverride?: string | null,
): string | null {
  const parsed = parseVersionSourceSpec(rootPath, versionSource, annaHomeOverride);
  if (!parsed || !existsSync(parsed.absPath)) return null;
  const { absPath, fieldPath } = parsed;

  const lower = absPath.toLowerCase();
  if (lower.endsWith(".json")) {
    const json = readJsonSafe(absPath);
    if (!json) return null;
    const val = getNestedJsonValue(json, fieldPath);
    if (typeof val === "string" && val.trim()) {
      const base = val.trim();
      if (
        fieldPath === "version" &&
        typeof json.versionCode === "number" &&
        Number.isFinite(json.versionCode) &&
        !base.includes("(")
      ) {
        return `${base} (${Math.round(json.versionCode)})`;
      }
      return base;
    }
    if (typeof val === "number" && Number.isFinite(val)) {
      return String(val);
    }
    return null;
  }

  if (lower.endsWith(".toml")) {
    try {
      const text = readFileSync(absPath, "utf8");
      const lines = text.split(/\r?\n/);
      const found = findTomlVersionLine(lines, fieldPath);
      if (found?.value) return found.value;
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Reads the exact raw version string from `versionSource` (without display suffixes like `(versionCode)`)
 * so version bumping operates on the true single-source-of-truth value.
 */
export function readRawVersionFromSource(
  rootPath: string | null | undefined,
  versionSource?: string | null,
  annaHomeOverride?: string | null,
): string | null {
  const parsed = parseVersionSourceSpec(rootPath, versionSource, annaHomeOverride);
  if (!parsed || !existsSync(parsed.absPath)) return null;
  const { absPath, fieldPath } = parsed;

  const lower = absPath.toLowerCase();
  if (lower.endsWith(".json")) {
    const json = readJsonSafe(absPath);
    if (!json) return null;
    const val = getNestedJsonValue(json, fieldPath);
    if (typeof val === "string" && val.trim()) return val.trim();
    if (typeof val === "number" && Number.isFinite(val)) return String(val);
    return null;
  }

  if (lower.endsWith(".toml")) {
    try {
      const text = readFileSync(absPath, "utf8");
      const lines = text.split(/\r?\n/);
      const found = findTomlVersionLine(lines, fieldPath);
      if (found?.value) return found.value;
    } catch {
      return null;
    }
  }

  return null;
}

export interface VersionSourceWriteResult {
  updated: boolean;
  absPath: string;
  fieldPath: string;
  previousVersion: string | null;
  nextVersion: string;
  previousContent: string;
}

/**
 * Atomically updates a channel's single-source-of-truth `versionSource` file (`.json` or `.toml`)
 * using temp-file + `renameSync`, preserving formatting, indentation, quotes, comments and EOL.
 * Enforces repo root boundary so manifests can never rewrite arbitrary files outside the repository.
 */
export function writeVersionToSource(
  rootPath: string,
  versionSource: string,
  nextVersion: string,
  annaHomeOverride?: string | null,
): VersionSourceWriteResult {
  const cleanNext = nextVersion.trim();
  if (!cleanNext) {
    throw new Error("Target version cannot be empty when updating versionSource");
  }
  const parsed = parseVersionSourceSpec(rootPath, versionSource, annaHomeOverride);
  if (!parsed) {
    throw new Error(`Invalid versionSource spec: "${versionSource}"`);
  }
  const { absPath, fieldPath, rawRelFile } = parsed;
  const annaHome = annaHomeOverride ?? process.env.ANNA_HOME ?? null;
  const allowedByRepo = isPathInsideDir(absPath, rootPath);
  const allowedByAnnaHome = Boolean(
    annaHome &&
      rawRelFile.replace(/\\/g, "/").startsWith("~/.anna/") &&
      isPathInsideDir(absPath, annaHome),
  );
  if (!allowedByRepo && !allowedByAnnaHome) {
    throw new Error(`versionSource path escapes project root: "${versionSource}"`);
  }
  if (!existsSync(absPath)) {
    throw new Error(`versionSource file not found: "${absPath}"`);
  }

  const originalText = readFileSync(absPath, "utf8");
  const eol = originalText.includes("\r\n") ? "\r\n" : "\n";
  const hasTrailingNewline = originalText.endsWith("\n");
  const lower = absPath.toLowerCase();

  if (lower.endsWith(".json")) {
    let jsonObj: unknown;
    try {
      jsonObj = JSON.parse(originalText);
    } catch (err) {
      throw new Error(
        `Failed to parse JSON versionSource "${absPath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!jsonObj || typeof jsonObj !== "object" || Array.isArray(jsonObj)) {
      throw new Error(`JSON versionSource "${absPath}" root must be an object`);
    }
    const keys = fieldPath.split(".").filter(Boolean);
    if (keys.length === 0) {
      throw new Error(`Invalid JSON field path "${fieldPath}" in "${versionSource}"`);
    }
    let cursor = jsonObj as Record<string, unknown>;
    for (let i = 0; i < keys.length - 1; i += 1) {
      const next = cursor[keys[i]!];
      if (!next || typeof next !== "object" || Array.isArray(next)) {
        throw new Error(`Nested JSON path "${fieldPath}" not found in "${absPath}"`);
      }
      cursor = next as Record<string, unknown>;
    }
    const leafKey = keys[keys.length - 1]!;
    const prevRaw = cursor[leafKey];
    const previousVersion =
      typeof prevRaw === "string"
        ? prevRaw.trim()
        : typeof prevRaw === "number" && Number.isFinite(prevRaw)
          ? String(prevRaw)
          : null;
    if (previousVersion === cleanNext) {
      return {
        updated: false,
        absPath,
        fieldPath,
        previousVersion,
        nextVersion: cleanNext,
        previousContent: originalText,
      };
    }

    cursor[leafKey] = cleanNext;
    const indentMatch = /^([ \t]+)"/m.exec(originalText);
    const indent = indentMatch ? indentMatch[1] : originalText.includes("\n") ? "  " : undefined;
    let serialized = JSON.stringify(jsonObj, null, indent);
    if (eol === "\r\n") {
      serialized = serialized.replace(/\n/g, "\r\n");
    }
    if (hasTrailingNewline) {
      serialized += eol;
    }
    atomicWriteTextFile(absPath, serialized);
    return {
      updated: true,
      absPath,
      fieldPath,
      previousVersion,
      nextVersion: cleanNext,
      previousContent: originalText,
    };
  }

  if (lower.endsWith(".toml")) {
    const lines = originalText.split(/\r?\n/);
    const found = findTomlVersionLine(lines, fieldPath);
    if (!found) {
      throw new Error(`TOML key "${fieldPath}" not found in "${absPath}"`);
    }
    if (found.value === cleanNext) {
      return {
        updated: false,
        absPath,
        fieldPath,
        previousVersion: found.value,
        nextVersion: cleanNext,
        previousContent: originalText,
      };
    }
    const updatedLines = lines.slice();
    updatedLines[found.lineIndex] = `${found.prefix}${found.quote}${cleanNext}${found.quote}${found.suffix}`;
    const serialized = updatedLines.join(eol);
    atomicWriteTextFile(absPath, serialized);
    return {
      updated: true,
      absPath,
      fieldPath,
      previousVersion: found.value,
      nextVersion: cleanNext,
      previousContent: originalText,
    };
  }

  throw new Error(`Unsupported versionSource format (expected .json or .toml): "${versionSource}"`);
}

/** Atomically restores a previously rewritten `versionSource` file when a release build fails. */
export function restoreVersionSourceContent(absPath: string, previousContent: string): void {
  if (!absPath || !existsSync(absPath)) return;
  atomicWriteTextFile(absPath, previousContent);
}

export function buildDefaultPortablePackageCommand(): string {
  return process.platform === "win32"
    ? "& './scripts/package-portable.ps1' -Ready"
    : "pwsh -NoProfile -File ./scripts/package-portable.ps1 -Ready";
}

export function hasProjectReleasesManifest(rootPath: string | null | undefined): boolean {
  if (!rootPath) return false;
  return existsSync(join(rootPath, ".anna", "releases.json"));
}

/**
 * Reads declarative release channels from `<rootPath>/.anna/releases.json` when present.
 * Supports:
 * - V2: `{ "$schema": "anna-releases-v2", "channels": [...] }`
 *   - Supports `strictPaths?: boolean` on channels: when `true` (standard for native mobile shell
 *     channels such as `mobile-apk` / `ios`), the channel is triggered ONLY by explicit `paths` matches
 *     and never receives unmatched-file fallback fan-out.
 * - V1: `{ "$schema": "anna-releases-v1", "profiles": [...] }` / `{ "profiles": [...] }`
 * - Bare array: `[...]`
 * Malformed or missing files degrade silently to `[]`.
 */
export function loadDeclaredReleaseChannels(rootPath: string | null | undefined): ReleaseProfileDTO[] {
  if (!rootPath) return [];
  const manifestPath = join(rootPath, ".anna", "releases.json");
  if (!existsSync(manifestPath)) return [];
  try {
    const rawText = readFileSync(manifestPath, "utf8");
    const parsed = JSON.parse(rawText) as unknown;
    let rawList: unknown = null;
    if (Array.isArray(parsed)) {
      rawList = parsed;
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.channels)) {
        rawList = obj.channels;
      } else if (Array.isArray(obj.profiles)) {
        rawList = obj.profiles;
      }
    }
    if (!rawList) return [];
    return sanitizeReleaseProfiles(rawList).map((ch) => ({
      ...ch,
      source: "declared" as const,
    }));
  } catch {
    return [];
  }
}

/** Backward-compatible alias for {@link loadDeclaredReleaseChannels}. */
export const loadDeclaredReleaseProfiles = loadDeclaredReleaseChannels;

function listDirSafe(dirPath: string): string[] {
  if (!existsSync(dirPath)) return [];
  try {
    return readdirSync(dirPath);
  } catch {
    return [];
  }
}

function detectPackageManagerPrefix(rootPath: string): string {
  if (existsSync(join(rootPath, "bun.lock")) || existsSync(join(rootPath, "bun.lockb"))) {
    return "bun run";
  }
  if (existsSync(join(rootPath, "pnpm-lock.yaml"))) return "pnpm run";
  if (existsSync(join(rootPath, "yarn.lock"))) return "yarn";
  return "npm run";
}

type DetectedMobileKind = "capacitor" | "react-native" | "flutter" | "native";

interface DetectedMobileApp {
  kind: DetectedMobileKind;
  relDir: string;
  absDir: string;
  hasAndroid: boolean;
  hasIos: boolean;
  iosProjectPattern?: string;
}

function listCandidateMobileDirs(rootPath: string): Array<{ relDir: string; absDir: string }> {
  const dirs: Array<{ relDir: string; absDir: string }> = [{ relDir: "", absDir: rootPath }];
  for (const parent of ["apps", "packages"]) {
    const parentAbs = join(rootPath, parent);
    for (const sub of listDirSafe(parentAbs)) {
      const subAbs = join(parentAbs, sub);
      try {
        if (statSync(subAbs).isDirectory()) {
          dirs.push({ relDir: `${parent}/${sub}`, absDir: subAbs });
        }
      } catch {
        // skip inaccessible entries
      }
    }
  }
  return dirs;
}

function readPackageDeps(pkg: Record<string, unknown> | null): Set<string> {
  const deps = new Set<string>();
  if (!pkg) return deps;
  for (const key of ["dependencies", "devDependencies", "peerDependencies"]) {
    const section = pkg[key];
    if (section && typeof section === "object" && !Array.isArray(section)) {
      for (const name of Object.keys(section as Record<string, unknown>)) {
        deps.add(name.toLowerCase());
      }
    }
  }
  return deps;
}

function isFlutterPubspec(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  try {
    const text = readFileSync(filePath, "utf8");
    return /^\s*flutter\s*:/m.test(text);
  } catch {
    return false;
  }
}

function hasAndroidNativeMarkers(absDir: string): boolean {
  const androidDir = join(absDir, "android");
  if (
    existsSync(join(androidDir, "build.gradle")) ||
    existsSync(join(androidDir, "build.gradle.kts")) ||
    existsSync(join(androidDir, "settings.gradle")) ||
    existsSync(join(androidDir, "settings.gradle.kts")) ||
    existsSync(join(androidDir, "app", "build.gradle")) ||
    existsSync(join(androidDir, "app", "build.gradle.kts"))
  ) {
    return true;
  }
  if (
    (existsSync(join(absDir, "app", "build.gradle")) ||
      existsSync(join(absDir, "app", "build.gradle.kts"))) &&
    (existsSync(join(absDir, "build.gradle")) ||
      existsSync(join(absDir, "build.gradle.kts")) ||
      existsSync(join(absDir, "settings.gradle")) ||
      existsSync(join(absDir, "settings.gradle.kts")))
  ) {
    return true;
  }
  return false;
}

function detectIosNativeMarkers(absDir: string): { hasIos: boolean; projectPattern?: string } {
  const iosDir = join(absDir, "ios");
  if (existsSync(iosDir)) {
    const iosEntries = listDirSafe(iosDir);
    if (
      iosEntries.some((f) => /^(Podfile|.*\.(xcodeproj|xcworkspace))$/i.test(f)) ||
      existsSync(join(iosDir, "App", "Info.plist"))
    ) {
      return { hasIos: true };
    }
  }
  const entries = listDirSafe(absDir);
  const xcodeProj = entries.find((f) => /\.(xcodeproj|xcworkspace)$/i.test(f));
  if (xcodeProj) {
    return { hasIos: true, projectPattern: `${xcodeProj}/**` };
  }
  return { hasIos: false };
}

function detectMobileApp(rootPath: string): DetectedMobileApp | null {
  const candidates = listCandidateMobileDirs(rootPath);

  // Pass 1: Capacitor (`capacitor.config.*`)
  for (const cand of candidates) {
    const entries = listDirSafe(cand.absDir);
    if (entries.some((f) => /^capacitor\.config\.(ts|js|json|mjs|cjs)$/i.test(f))) {
      const hasAndroid = existsSync(join(cand.absDir, "android"));
      const hasIos = existsSync(join(cand.absDir, "ios"));
      return { kind: "capacitor", relDir: cand.relDir, absDir: cand.absDir, hasAndroid, hasIos };
    }
  }

  // Pass 2: Flutter (`pubspec.yaml` with `flutter:` section)
  for (const cand of candidates) {
    if (isFlutterPubspec(join(cand.absDir, "pubspec.yaml"))) {
      return {
        kind: "flutter",
        relDir: cand.relDir,
        absDir: cand.absDir,
        hasAndroid: existsSync(join(cand.absDir, "android")),
        hasIos: existsSync(join(cand.absDir, "ios")),
      };
    }
  }

  // Pass 3: React Native / Expo (`react-native` or `expo` dependency / `react-native.config.*`)
  for (const cand of candidates) {
    const entries = listDirSafe(cand.absDir);
    const pkg = readJsonSafe(join(cand.absDir, "package.json"));
    const deps = readPackageDeps(pkg);
    const isRn =
      deps.has("react-native") ||
      deps.has("expo") ||
      entries.some((f) => /^react-native\.config\.(ts|js|mjs|cjs)$/i.test(f));
    if (isRn) {
      return {
        kind: "react-native",
        relDir: cand.relDir,
        absDir: cand.absDir,
        hasAndroid: existsSync(join(cand.absDir, "android")),
        hasIos: existsSync(join(cand.absDir, "ios")),
      };
    }
  }

  // Pass 4: Pure Native Android / iOS (`build.gradle*` / `ios/Podfile` / `*.xcodeproj`)
  for (const cand of candidates) {
    const hasAndroid = hasAndroidNativeMarkers(cand.absDir);
    const iosInfo = detectIosNativeMarkers(cand.absDir);
    if (hasAndroid || iosInfo.hasIos) {
      return {
        kind: "native",
        relDir: cand.relDir,
        absDir: cand.absDir,
        hasAndroid,
        hasIos: iosInfo.hasIos,
        ...(iosInfo.projectPattern ? { iosProjectPattern: iosInfo.projectPattern } : {}),
      };
    }
  }

  return null;
}

/**
 * Six-category read-only repository feature sniffer (Release V2.5 §3.2, ~0.08ms, zero disk writes).
 * Detects:
 * 1. ANNA standalone plugins (`anna-plugin.json` / `scripts/pack-*plugin*`)
 * 2. `nsh` native desktop (`scripts/package-portable.ps1` / `apps/desktop/nsh.json` / `nsh.json`)
 * 3. Mobile apps (Capacitor / React Native / Expo / Flutter / Android / iOS)
 *    -> Standard two-channel template: `mobile-ota` (hot update) + `mobile-apk` (native shell with `strictPaths: true`)
 * 4. Win installer / Tauri / Electron (`*.iss`, `*.nsi`, `src-tauri/tauri.conf.json`, `electron-builder.*`)
 * 5. macOS cross-platform builds (`scripts/*mac*.sh`, `package_mac.sh` -> `mac-public` in `record` mode on Windows)
 * 6. Generic package repos (`package.json`, `scripts/release.*`, `Cargo.toml`, `go.mod`, `pyproject.toml`, `Makefile`)
 */
export function sniffProjectReleaseChannels(rootPath: string | null | undefined): ReleaseProfileDTO[] {
  if (!rootPath || !existsSync(rootPath)) return [];
  const channels: ReleaseProfileDTO[] = [];
  const seenIds = new Set<string>();
  const push = (ch: ReleaseProfileDTO) => {
    const key = ch.id.toLowerCase();
    if (seenIds.has(key)) return;
    seenIds.add(key);
    channels.push({ ...ch, source: "sniffed" });
  };
  const hasFormal = () => channels.some((c) => !isPreviewReleaseProfile(c));

  const rootEntries = listDirSafe(rootPath);
  const scriptsEntries = listDirSafe(join(rootPath, "scripts"));
  const pmPrefix = detectPackageManagerPrefix(rootPath);
  const rootPkg = readJsonSafe(join(rootPath, "package.json"));
  const rootScripts =
    rootPkg?.scripts && typeof rootPkg.scripts === "object" && !Array.isArray(rootPkg.scripts)
      ? (rootPkg.scripts as Record<string, unknown>)
      : null;
  const hasRootScript = (name: string) =>
    Boolean(rootScripts && typeof rootScripts[name] === "string" && String(rootScripts[name]).trim());

  // 1. ANNA standalone plugin (`anna-plugin.json` or `scripts/pack-*plugin*`)
  const pluginManifestPath = join(rootPath, "anna-plugin.json");
  const packPluginScript = scriptsEntries.find((f) => /^pack-.*plugin.*\.(ts|js|mjs|ps1|sh)$/i.test(f));
  if (existsSync(pluginManifestPath) || packPluginScript || existsSync(join(rootPath, "scripts", "package-plugin.ps1"))) {
    const manifestJson = readJsonSafe(pluginManifestPath);
    const pluginId =
      typeof manifestJson?.id === "string" && manifestJson.id.trim()
        ? manifestJson.id.trim()
        : "plugin";
    const isTsPack = Boolean(packPluginScript && /\.(ts|js|mjs)$/i.test(packPluginScript));
    const localCmd = isTsPack
      ? `bun run scripts/${packPluginScript} --install-plugins-dir ~/.anna/plugins`
      : existsSync(join(rootPath, "scripts", "package-plugin.ps1"))
        ? process.platform === "win32"
          ? "& './scripts/package-plugin.ps1'"
          : "pwsh -NoProfile -File ./scripts/package-plugin.ps1"
        : null;
    const publicCmd = isTsPack
      ? `bun run scripts/${packPluginScript}`
      : localCmd;

    if (existsSync(pluginManifestPath)) {
      push({
        id: "local-plugin",
        name: "本地安装插件",
        mode: localCmd ? "script" : "record",
        kind: "local",
        settlesCards: true,
        paths: ["src/**", "assets/**", "anna-plugin.json"],
        excludePaths: ["**/*.test.*", "**/*.spec.*", "docs/**"],
        versionSource: "anna-plugin.json#version",
        packageCmd: localCmd,
        artifactPaths: [`~/.anna/plugins/${pluginId}/anna-plugin.json`],
        releasePrompt: null,
        lastReleaseCommit: null,
      });
      push({
        id: "public-plugin",
        name: "公开插件包",
        mode: publicCmd ? "script" : "record",
        kind: "public",
        settlesCards: true,
        paths: ["src/**", "assets/**", "anna-plugin.json"],
        excludePaths: ["**/*.test.*", "**/*.spec.*", "docs/**"],
        versionSource: "anna-plugin.json#version",
        packageCmd: publicCmd,
        artifactPaths: ["dist/**/*.annaplugin"],
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    } else if (existsSync(join(rootPath, "scripts", "package-plugin.ps1"))) {
      push({
        id: "plugin",
        name: "插件包 (.annaplugin)",
        mode: "script",
        kind: "local",
        settlesCards: true,
        packageCmd: localCmd,
        artifactPaths: ["dist/**/*.annaplugin"],
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    }
  }

  // 2. `nsh` native desktop (`scripts/package-portable.ps1` | `apps/desktop/nsh.json` | `nsh.json`)
  const hasPortableScript = existsSync(join(rootPath, "scripts", "package-portable.ps1"));
  const hasAppsDesktopNsh = existsSync(join(rootPath, "apps", "desktop", "nsh.json"));
  const hasRootNsh = existsSync(join(rootPath, "nsh.json"));
  if (hasPortableScript || hasAppsDesktopNsh || hasRootNsh) {
    const isMonorepoDesktop = hasAppsDesktopNsh || existsSync(join(rootPath, "apps", "desktop"));
    push({
      id: "desktop",
      aliases: ["portable"],
      name: "桌面便携版",
      mode: "script",
      kind: "local",
      settlesCards: true,
      paths: isMonorepoDesktop
        ? [
            "apps/desktop/**",
            "packages/daemon/**",
            "packages/shared/**",
            "scripts/package-portable.ps1",
            "scripts/upgrade-portable.ps1",
            "scripts/patch-nsh-*.ps1",
          ]
        : ["src/**", "nsh.json", "scripts/**"],
      excludePaths: ["**/*.test.*", "**/*.spec.*", "docs/**"],
      versionSource: hasAppsDesktopNsh
        ? "apps/desktop/nsh.json#version"
        : hasRootNsh
          ? "nsh.json#version"
          : "package.json#version",
      packageCmd: hasPortableScript ? buildDefaultPortablePackageCommand() : hasRootScript("build") ? `${pmPrefix} build` : null,
      artifactPaths: hasPortableScript
        ? ["dist/portable-ready/ANNA.exe", "dist/portable-ready/nsh/build-meta.json"]
        : undefined,
      releasePrompt: null,
      lastReleaseCommit: null,
    });
  }

  // 3. Mobile apps (Capacitor / React Native / Expo / Flutter / Android / iOS)
  //    Standard template: `mobile-ota` (hot update) + `mobile-apk` (native shell with `strictPaths: true`)
  const mobileApp = detectMobileApp(rootPath);
  if (mobileApp) {
    const mobilePkg = readJsonSafe(join(mobileApp.absDir, "package.json"));
    const mobileScripts =
      mobilePkg?.scripts && typeof mobilePkg.scripts === "object" && !Array.isArray(mobilePkg.scripts)
        ? (mobilePkg.scripts as Record<string, unknown>)
        : null;
    const hasMobileScript = (name: string) =>
      Boolean(mobileScripts && typeof mobileScripts[name] === "string" && String(mobileScripts[name]).trim());
    const prefix = mobileApp.relDir ? `${mobileApp.relDir}/` : "";
    const cdCmd = mobileApp.relDir
      ? process.platform === "win32"
        ? `Set-Location ${mobileApp.relDir}; `
        : `cd ${mobileApp.relDir} && `
      : "";
    const mobilePm = detectPackageManagerPrefix(mobileApp.absDir);
    const hasSharedPkg = existsSync(join(rootPath, "packages", "shared"));

    if (mobileApp.kind === "capacitor") {
      const hasOtaScript = hasMobileScript("bundle:ota");
      const hasApkScript = hasMobileScript("android:apk");
      const nativePaths = [
        `${prefix}android/**`,
        ...(mobileApp.hasIos ? [`${prefix}ios/**`] : []),
        `${prefix}capacitor.config.*`,
        `${prefix}package.json`,
      ];
      push({
        id: "mobile-ota",
        name: "手机热更包",
        description: "手机端免重装热更",
        mode: hasOtaScript ? "script" : "record",
        kind: "local",
        settlesCards: true,
        paths: [
          `${prefix}src/**`,
          `${prefix}public/**`,
          `${prefix}index.html`,
          `${prefix}vite.config.*`,
          ...(hasSharedPkg ? ["packages/shared/**"] : []),
        ],
        excludePaths: [
          `${prefix}android/**`,
          ...(mobileApp.hasIos ? [`${prefix}ios/**`] : []),
          "**/*.test.*",
          "**/*.spec.*",
          "docs/**",
        ],
        versionSource: "dist/mobile/version.json#webBundleVersion",
        packageCmd: hasOtaScript ? `${cdCmd}${mobilePm} bundle:ota` : null,
        artifactPaths: ["dist/mobile/web-bundle.zip", "dist/mobile/version.json"],
        releasePrompt: null,
        lastReleaseCommit: null,
      });
      push({
        id: "mobile-apk",
        name: "手机 APK",
        description: "安卓完整安装包（仅改原生底层需打）",
        mode: hasApkScript ? "script" : "record",
        kind: "public",
        settlesCards: true,
        strictPaths: true,
        paths: nativePaths,
        excludePaths: ["**/*.test.*", "**/*.spec.*", "docs/**"],
        versionSource: `${prefix}package.json#version`,
        packageCmd: hasApkScript ? `${cdCmd}${mobilePm} android:apk` : null,
        artifactPaths: hasApkScript
          ? ["dist/mobile/ANNA-Mobile.apk", "dist/mobile/version.json"]
          : [`${prefix}android/app/build/outputs/apk/**/*.apk`, "dist/mobile/*.apk"],
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    } else if (mobileApp.kind === "flutter") {
      const otaScript = ["bundle:ota", "ota"].find(hasMobileScript);
      const nativePaths = [
        `${prefix}android/**`,
        ...(mobileApp.hasIos ? [`${prefix}ios/**`] : []),
        `${prefix}pubspec.yaml`,
      ];
      push({
        id: "mobile-ota",
        name: "手机热更包",
        description: "手机端免重装热更",
        mode: otaScript ? "script" : "record",
        kind: "local",
        settlesCards: true,
        paths: [`${prefix}lib/**`, `${prefix}assets/**`],
        excludePaths: [
          `${prefix}android/**`,
          `${prefix}ios/**`,
          `${prefix}test/**`,
          "**/*.test.*",
          "**/*.spec.*",
          "docs/**",
        ],
        packageCmd: otaScript ? `${cdCmd}${mobilePm} ${otaScript}` : null,
        releasePrompt: null,
        lastReleaseCommit: null,
      });
      push({
        id: "mobile-apk",
        name: "手机 APK",
        description: "手机原生安装包（仅改原生底层需打）",
        mode: "script",
        kind: "public",
        settlesCards: true,
        strictPaths: true,
        paths: nativePaths,
        excludePaths: [`${prefix}test/**`, "**/*.test.*", "**/*.spec.*", "docs/**"],
        packageCmd: `${cdCmd}flutter build apk --release`,
        artifactPaths: [`${prefix}build/app/outputs/flutter-apk/*.apk`],
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    } else if (mobileApp.kind === "react-native") {
      const otaScript = ["bundle:ota", "ota", "eas:update", "update"].find(hasMobileScript);
      const apkScript = ["android:apk", "build:android", "android:release"].find(hasMobileScript);
      const nativePaths = [
        `${prefix}android/**`,
        ...(mobileApp.hasIos ? [`${prefix}ios/**`] : []),
        `${prefix}app.json`,
        `${prefix}app.config.*`,
        `${prefix}package.json`,
      ];
      push({
        id: "mobile-ota",
        name: "手机热更包",
        description: "手机端免重装热更",
        mode: otaScript ? "script" : "record",
        kind: "local",
        settlesCards: true,
        paths: [
          `${prefix}src/**`,
          `${prefix}app/**`,
          `${prefix}assets/**`,
          `${prefix}App.*`,
          `${prefix}index.*`,
          ...(hasSharedPkg ? ["packages/shared/**"] : []),
        ],
        excludePaths: [
          `${prefix}android/**`,
          `${prefix}ios/**`,
          "**/*.test.*",
          "**/*.spec.*",
          "docs/**",
        ],
        versionSource: `${prefix}package.json#version`,
        packageCmd: otaScript ? `${cdCmd}${mobilePm} ${otaScript}` : null,
        releasePrompt: null,
        lastReleaseCommit: null,
      });
      push({
        id: "mobile-apk",
        name: "手机 APK",
        description: "手机原生安装包（仅改原生底层需打）",
        mode: apkScript ? "script" : "record",
        kind: "public",
        settlesCards: true,
        strictPaths: true,
        paths: nativePaths,
        excludePaths: ["**/*.test.*", "**/*.spec.*", "docs/**"],
        versionSource: `${prefix}package.json#version`,
        packageCmd: apkScript ? `${cdCmd}${mobilePm} ${apkScript}` : null,
        artifactPaths: [`${prefix}android/app/build/outputs/apk/**/*.apk`, "dist/mobile/*.apk"],
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    } else {
      // Pure Native Android / iOS
      const nativePaths: string[] = [];
      if (mobileApp.hasAndroid) {
        if (existsSync(join(mobileApp.absDir, "android"))) {
          nativePaths.push(`${prefix}android/**`);
        } else {
          nativePaths.push(
            `${prefix}app/src/**`,
            `${prefix}app/build.gradle*`,
            `${prefix}build.gradle*`,
            `${prefix}settings.gradle*`,
          );
        }
      }
      if (mobileApp.hasIos) {
        if (existsSync(join(mobileApp.absDir, "ios"))) {
          nativePaths.push(`${prefix}ios/**`);
        } else if (mobileApp.iosProjectPattern) {
          nativePaths.push(`${prefix}${mobileApp.iosProjectPattern}`, `${prefix}**/*.swift`, `${prefix}Info.plist`);
        } else {
          nativePaths.push(`${prefix}ios/**`);
        }
      }
      if (nativePaths.length === 0) {
        nativePaths.push(`${prefix}android/**`, `${prefix}ios/**`);
      }

      push({
        id: "mobile-ota",
        name: "手机热更包",
        description: "手机端免重装热更",
        mode: "record",
        kind: "local",
        settlesCards: true,
        paths: [
          `${prefix}src/**`,
          `${prefix}web/**`,
          `${prefix}assets/**`,
          ...(hasSharedPkg ? ["packages/shared/**"] : []),
        ],
        excludePaths: [
          `${prefix}android/**`,
          `${prefix}ios/**`,
          "**/*.test.*",
          "**/*.spec.*",
          "docs/**",
        ],
        releasePrompt: null,
        lastReleaseCommit: null,
      });
      push({
        id: "mobile-apk",
        name: "手机 APK",
        description: "手机原生安装包（仅改原生底层需打）",
        mode: "record",
        kind: "public",
        settlesCards: true,
        strictPaths: true,
        paths: nativePaths,
        excludePaths: ["**/*.test.*", "**/*.spec.*", "docs/**"],
        artifactPaths: mobileApp.hasAndroid
          ? [`${prefix}android/app/build/outputs/apk/**/*.apk`, `${prefix}app/build/outputs/apk/**/*.apk`]
          : undefined,
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    }
  }

  // 4. Win Installer / Tauri / Electron (`*.iss`, `*.nsi`, `src-tauri/tauri.conf.json`, `electron-builder.*`)
  const hasTauri = existsSync(join(rootPath, "src-tauri", "tauri.conf.json"));
  const hasElectronBuilder = rootEntries.some((f) => /^electron-builder\./i.test(f));
  const hasInno =
    rootEntries.some((f) => /\.iss$/i.test(f)) ||
    listDirSafe(join(rootPath, "installer")).some((f) => /\.iss$/i.test(f));
  const hasNsis =
    rootEntries.some((f) => /\.nsi$/i.test(f)) ||
    listDirSafe(join(rootPath, "installer")).some((f) => /\.nsi$/i.test(f));

  if ((hasTauri || hasElectronBuilder || hasInno || hasNsis) && !seenIds.has("desktop")) {
    const verSrc = hasTauri ? "src-tauri/tauri.conf.json#version" : "package.json#version";
    const winLocalScript = ["package:local", "build:win", "tauri:build", "electron:build", "build"].find(
      hasRootScript,
    );
    const winPublicScript = ["package:public", "release:win", "dist:win", "dist", "release"].find(
      hasRootScript,
    );
    const basePaths = hasTauri ? ["src/**", "src-tauri/**"] : ["src/**", "package.json"];

    push({
      id: "win-local",
      name: "Win 本地版",
      mode: "script",
      kind: "local",
      settlesCards: true,
      paths: basePaths,
      excludePaths: ["**/*.test.*", "**/*.spec.*", "docs/**"],
      versionSource: verSrc,
      packageCmd: winLocalScript ? `${pmPrefix} ${winLocalScript}` : null,
      artifactPaths: ["dist/*.exe"],
      releasePrompt: null,
      lastReleaseCommit: null,
    });
    push({
      id: "win-public",
      name: "Win 公开版",
      mode: "script",
      kind: "public",
      settlesCards: true,
      paths: [...basePaths, ...(hasInno ? ["installer/*.iss", "*.iss"] : []), ...(hasNsis ? ["installer/*.nsi", "*.nsi"] : [])],
      excludePaths: ["**/*.test.*", "**/*.spec.*", "docs/**"],
      versionSource: verSrc,
      packageCmd: winPublicScript ? `${pmPrefix} ${winPublicScript}` : null,
      artifactPaths: ["dist/*.exe", "dist/*.msi"],
      releasePrompt: null,
      lastReleaseCommit: null,
    });
  }

  // 5. macOS cross-platform build (`scripts/*mac*.sh`, `package_mac.sh`)
  const macScript =
    scriptsEntries.find((f) => /mac.*\.sh$/i.test(f)) ??
    rootEntries.find((f) => /^package_mac\.sh$/i.test(f));
  if (macScript) {
    const relMacScript = scriptsEntries.includes(macScript) ? `scripts/${macScript}` : macScript;
    const isDarwin = process.platform === "darwin";
    push({
      id: "mac-public",
      name: "Mac 公开版 (.dmg)",
      mode: isDarwin ? "script" : "record",
      kind: "public",
      settlesCards: true,
      paths: [
        ...(hasTauri ? ["src/**", "src-tauri/**"] : ["src/**"]),
        relMacScript,
      ],
      excludePaths: ["**/*.test.*", "**/*.spec.*", "docs/**"],
      versionSource: hasTauri ? "src-tauri/tauri.conf.json#version" : "package.json#version",
      packageCmd: isDarwin ? `sh ./${relMacScript}` : null,
      artifactPaths: ["dist/*.dmg"],
      releasePrompt: null,
      lastReleaseCommit: null,
    });
  }

  // 6. Generic single-package / multi-script repo (`package.json`, `scripts/release.*`, `Cargo.toml`, `go.mod`, `pyproject.toml`, `Makefile`)
  if (!hasFormal() && rootScripts) {
    const previewScript = ["build:dev", "build:preview", "preview:build", "package:dev"].find(
      hasRootScript,
    );
    if (previewScript) {
      push({
        id: "preview",
        name: "DEV 预览构建",
        mode: "script",
        kind: "preview",
        settlesCards: false,
        versionSource: "package.json#version",
        packageCmd: `${pmPrefix} ${previewScript}`,
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    }

    const localScript = [
      "package:local",
      "package",
      "build:desktop",
      "tauri:build",
      "electron:build",
      "dist",
    ].find(hasRootScript);
    if (localScript) {
      push({
        id: "local",
        name: "本地构建包",
        mode: "script",
        kind: "local",
        settlesCards: true,
        versionSource: "package.json#version",
        packageCmd: `${pmPrefix} ${localScript}`,
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    }

    const publicScript = [
      "package:public",
      "release",
      "build:release",
      "publish",
      "deploy",
    ].find(hasRootScript);
    if (publicScript) {
      push({
        id: "public",
        name: "公开发布",
        mode: "script",
        kind: "public",
        settlesCards: true,
        versionSource: "package.json#version",
        packageCmd: `${pmPrefix} ${publicScript}`,
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    }

    if (!hasFormal() && hasRootScript("build")) {
      push({
        id: "release",
        name: "生产构建",
        mode: "script",
        kind: "release",
        settlesCards: true,
        versionSource: "package.json#version",
        packageCmd: `${pmPrefix} build`,
        releasePrompt: null,
        lastReleaseCommit: null,
      });
    }
  }

  if (!hasFormal()) {
    const scriptCandidates: Array<{ rel: string; cmd: string }> = [
      {
        rel: join("scripts", "release.ps1"),
        cmd:
          process.platform === "win32"
            ? "& './scripts/release.ps1'"
            : "pwsh -NoProfile -File ./scripts/release.ps1",
      },
      {
        rel: join("scripts", "build-release.ps1"),
        cmd:
          process.platform === "win32"
            ? "& './scripts/build-release.ps1'"
            : "pwsh -NoProfile -File ./scripts/build-release.ps1",
      },
      { rel: join("scripts", "release.sh"), cmd: "sh ./scripts/release.sh" },
      { rel: join("scripts", "build-release.sh"), cmd: "sh ./scripts/build-release.sh" },
    ];
    for (const cand of scriptCandidates) {
      if (existsSync(join(rootPath, cand.rel))) {
        push({
          id: "release",
          name: "脚本发版",
          mode: "script",
          kind: "release",
          settlesCards: true,
          packageCmd: cand.cmd,
          releasePrompt: null,
          lastReleaseCommit: null,
        });
        break;
      }
    }
  }

  if (!hasFormal() && existsSync(join(rootPath, "Cargo.toml"))) {
    push({
      id: "release",
      name: "Cargo Release",
      mode: "script",
      kind: "release",
      settlesCards: true,
      versionSource: "Cargo.toml#version",
      packageCmd: "cargo build --release",
      releasePrompt: null,
      lastReleaseCommit: null,
    });
  }
  if (!hasFormal() && existsSync(join(rootPath, "go.mod"))) {
    push({
      id: "release",
      name: "Go Build",
      mode: "script",
      kind: "release",
      settlesCards: true,
      packageCmd: "go build ./...",
      releasePrompt: null,
      lastReleaseCommit: null,
    });
  }
  if (!hasFormal() && existsSync(join(rootPath, "pyproject.toml"))) {
    push({
      id: "release",
      name: "Python Build",
      mode: "script",
      kind: "release",
      settlesCards: true,
      versionSource: "pyproject.toml#version",
      packageCmd: "python -m build",
      releasePrompt: null,
      lastReleaseCommit: null,
    });
  }
  if (!hasFormal() && existsSync(join(rootPath, "Makefile"))) {
    try {
      const mk = readFileSync(join(rootPath, "Makefile"), "utf8");
      if (/^release\s*:/m.test(mk)) {
        push({
          id: "release",
          name: "Make Release",
          mode: "script",
          kind: "release",
          settlesCards: true,
          packageCmd: "make release",
          releasePrompt: null,
          lastReleaseCommit: null,
        });
      } else if (/^build\s*:/m.test(mk)) {
        push({
          id: "release",
          name: "Make Build",
          mode: "script",
          kind: "release",
          settlesCards: true,
          packageCmd: "make build",
          releasePrompt: null,
          lastReleaseCommit: null,
        });
      }
    } catch {
      // Ignore unreadable Makefile
    }
  }

  return sanitizeReleaseProfiles(channels);
}

/** Backward-compatible alias for {@link sniffProjectReleaseChannels}. */
export const detectProjectReleaseProfiles = sniffProjectReleaseChannels;

/**
 * Serializes declarative channel configs cleanly into `.anna/releases.json` (V2 schema).
 * Deliberately strips runtime watermark fields (`lastReleaseCommit`, `version`, `source`)
 * so routine releases never dirty the Git working tree.
 */
export function writeProjectReleasesManifestV2(
  rootPath: string,
  channels: readonly ReleaseProfileDTO[],
  opts?: { overwrite?: boolean },
): { created: boolean; existed: boolean; manifestPath: string; channels: ReleaseProfileDTO[] } {
  const cleanRoot = (rootPath ?? "").trim();
  const manifestPath = cleanRoot ? join(cleanRoot, ".anna", "releases.json") : "";
  if (!cleanRoot || !existsSync(cleanRoot)) {
    return { created: false, existed: false, manifestPath, channels: [] };
  }
  const existed = existsSync(manifestPath);
  if (existed && !opts?.overwrite) {
    return {
      created: false,
      existed: true,
      manifestPath,
      channels: loadDeclaredReleaseChannels(cleanRoot),
    };
  }
  const sanitized = sanitizeReleaseProfiles(channels);
  if (sanitized.length === 0) {
    return { created: false, existed, manifestPath, channels: [] };
  }
  const serialized = sanitized.map((ch) => ({
    id: ch.id,
    ...(ch.aliases && ch.aliases.length > 0 ? { aliases: ch.aliases } : {}),
    name: ch.name,
    ...(ch.description ? { description: ch.description } : {}),
    mode: ch.mode,
    ...(ch.kind ? { kind: ch.kind } : {}),
    ...(ch.settlesCards !== undefined ? { settlesCards: ch.settlesCards } : {}),
    ...(ch.strictPaths !== undefined ? { strictPaths: ch.strictPaths } : {}),
    ...(ch.paths && ch.paths.length > 0 ? { paths: ch.paths } : {}),
    ...(ch.excludePaths && ch.excludePaths.length > 0 ? { excludePaths: ch.excludePaths } : {}),
    ...(ch.versionSource ? { versionSource: ch.versionSource } : {}),
    ...(ch.versionPolicy ? { versionPolicy: ch.versionPolicy } : {}),
    ...(ch.postPublishSteps && ch.postPublishSteps.length > 0
      ? { postPublishSteps: ch.postPublishSteps }
      : {}),
    ...(ch.packageCmd ? { packageCmd: ch.packageCmd } : {}),
    ...(ch.artifactPaths && ch.artifactPaths.length > 0 ? { artifactPaths: ch.artifactPaths } : {}),
    ...(ch.releasePrompt ? { releasePrompt: ch.releasePrompt } : {}),
    ...(ch.timeoutMs ? { timeoutMs: ch.timeoutMs } : {}),
  }));
  mkdirSync(join(cleanRoot, ".anna"), { recursive: true });
  writeFileSync(
    manifestPath,
    `${JSON.stringify({ $schema: "anna-releases-v2", channels: serialized }, null, 2)}\n`,
    "utf8",
  );
  return {
    created: !existed,
    existed,
    manifestPath,
    channels: loadDeclaredReleaseChannels(cleanRoot),
  };
}

/**
 * Ensures `<rootPath>/.anna/releases.json` exists by scanning build/release conventions when missing.
 * NEVER overwrites an already-existing `.anna/releases.json`.
 */
export function ensureProjectReleasesManifest(rootPath: string | null | undefined): {
  created: boolean;
  existed: boolean;
  manifestPath: string;
  profiles: ReleaseProfileDTO[];
} {
  const cleanRoot = (rootPath ?? "").trim();
  const manifestPath = cleanRoot ? join(cleanRoot, ".anna", "releases.json") : "";
  if (!cleanRoot || !existsSync(cleanRoot)) {
    return { created: false, existed: false, manifestPath, profiles: [] };
  }
  if (existsSync(manifestPath)) {
    return {
      created: false,
      existed: true,
      manifestPath,
      profiles: loadDeclaredReleaseChannels(cleanRoot),
    };
  }
  const detected = sniffProjectReleaseChannels(cleanRoot);
  if (detected.length === 0) {
    return { created: false, existed: false, manifestPath, profiles: [] };
  }
  try {
    const res = writeProjectReleasesManifestV2(cleanRoot, detected, { overwrite: false });
    return {
      created: res.created,
      existed: res.existed,
      manifestPath: res.manifestPath,
      profiles: res.channels,
    };
  } catch {
    return { created: false, existed: false, manifestPath, profiles: detected };
  }
}
