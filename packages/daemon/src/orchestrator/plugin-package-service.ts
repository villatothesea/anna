/**
 * `.annaplugin` package management service for ANNA Daemon (`annad`).
 *
 * Responsibilities:
 * 1. Validate & inspect `.annaplugin` ZIP archives (enforcing `hostApp === "anna"`, valid manifest,
 *    directory entry module presence, Zip-Slip protection).
 * 2. Atomically extract & install / upgrade packages into `~/.anna/plugins/<pluginId>/` so ANNA
 *    portable upgrades never wipe user-installed plugins.
 * 3. Persist plugin registry metadata (`~/.anna/plugins/registry.json`) for enable/disable,
 *    revision cache-busting, and clean uninstallation.
 * 4. Queue or hot-forward single-instance double-click install intents (`--install-plugin "%1"`).
 * 5. Register / verify Windows current-user (`HKCU\Software\Classes\.annaplugin`) file association
 *    without requiring administrator privileges.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  ANNA_PLUGIN_FILE_EXT,
  ANNA_PLUGIN_HOST_APP,
  isAnnaPluginFileName,
  validatePluginManifest,
  type AnnaPluginManifest,
  type InstalledPluginPackageDTO,
  type PluginFileAssociationStatusDTO,
  type PluginPackageCheckUpdatesResult,
  type PluginPackageErrorCode,
  type PluginPackageInspectResult,
  type PluginPackageInstallResult,
  type PluginPackageUpdateInfoDTO,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import { parseZipEntries, type ZipEntry } from "./plugin-zip.ts";

export const ANNA_PLUGIN_MANIFEST_FILE = "anna-plugin.json";
export const ANNA_PLUGIN_REGISTRY_FILE = "registry.json";
export const ANNA_PLUGIN_PROG_ID = "ANNA.PluginPackage";
export const ANNA_PLUGIN_CONTENT_TYPE = "application/vnd.anna.plugin+zip";

interface PersistedRegistryRecord {
  id: string;
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
  revision: string;
  sourceFileName?: string;
  sourcePath?: string;
  sourceSha256?: string;
}

interface PersistedRegistryFile {
  version: 1;
  plugins: Record<string, PersistedRegistryRecord>;
}

export interface PluginPackageInput {
  filePath?: string;
  fileName?: string;
  zipBase64?: string;
  expectedPluginId?: string;
}

export interface RegExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export type RegCommandRunner = (args: string[]) => RegExecResult;

export interface PluginPackageServiceDeps {
  pluginsDir: string;
  journal: EventJournal;
  /** Platform override (tests). Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Default ANNA.exe path resolver for Windows file association registration. */
  resolveDefaultExePath?: () => string | null;
  /** Injectable `reg.exe` runner for deterministic headless testing. */
  runRegCommand?: RegCommandRunner;
  /** Optional provider of ANNA-managed local project roots to scan for `dist/plugins/*.annaplugin` artifacts. */
  listProjectRoots?: () => string[];
}

interface ValidatedArchive {
  manifest: AnnaPluginManifest;
  entries: ZipEntry[];
  fileName: string;
  fileSize: number;
  sha256: string;
  resolvedSourcePath?: string;
}

interface LocalPackageCandidate {
  filePath: string;
  fileName: string;
  pluginId: string;
  version: string;
  sha256: string;
  mtimeMs: number;
}

const MAX_SCAN_ARCHIVE_BYTES = 64 * 1024 * 1024;
const ARCHIVE_MANIFEST_CACHE_MAX = 128;

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizePathKey(p: string, platform: NodeJS.Platform): string {
  const abs = resolve(p);
  return platform === "win32" ? abs.toLowerCase() : abs;
}

function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.split("-", 2);
    const parts = (core ?? "0.0.0").split(".").map((n) => Number.parseInt(n, 10) || 0);
    return { major: parts[0] ?? 0, minor: parts[1] ?? 0, patch: parts[2] ?? 0, pre: pre ?? "" };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

function defaultRunRegCommand(args: string[]): RegExecResult {
  try {
    const stdout = execFileSync("reg.exe", args, {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
    });
    return { ok: true, stdout: stdout ?? "", stderr: "" };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    return {
      ok: false,
      stdout: typeof e.stdout === "string" ? e.stdout : (e.stdout?.toString("utf8") ?? ""),
      stderr: typeof e.stderr === "string" ? e.stderr : (e.stderr?.toString("utf8") ?? e.message ?? String(err)),
    };
  }
}

function defaultResolveAnnaExePath(): string | null {
  const candidates: string[] = [];
  const appDir = process.env.ANNA_APP_DIR?.trim();
  if (appDir) {
    candidates.push(join(appDir, "ANNA.exe"));
  }
  const buildMeta = process.env.ANNA_BUILD_META?.trim();
  if (buildMeta && existsSync(buildMeta)) {
    try {
      const parsed = JSON.parse(readFileSync(buildMeta, "utf8")) as { installDir?: string };
      if (parsed.installDir) candidates.push(join(parsed.installDir, "ANNA.exe"));
    } catch {
      // ignore malformed build-meta
    }
  }
  for (const c of candidates) {
    if (existsSync(c)) return resolve(c);
  }
  return candidates[0] ? resolve(candidates[0]) : null;
}

function parseRegQueryDefaultValue(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/REG_(?:EXPAND_)?SZ\s+(.+)$/i);
    if (m && m[1]) return m[1].trim();
  }
  return null;
}

function normalizeEntryRelPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

export class PluginPackageService {
  private readonly pluginsDir: string;
  private readonly registryPath: string;
  private readonly journal: EventJournal;
  private readonly platform: NodeJS.Platform;
  private readonly resolveDefaultExePath: () => string | null;
  private readonly runRegCommand: RegCommandRunner;
  private readonly listProjectRoots: () => string[];
  private readonly pendingInstallPaths: string[] = [];
  private readonly archiveManifestCache = new Map<string, { id: string; version: string } | null>();

  constructor(deps: PluginPackageServiceDeps) {
    this.pluginsDir = resolve(deps.pluginsDir);
    this.registryPath = join(this.pluginsDir, ANNA_PLUGIN_REGISTRY_FILE);
    this.journal = deps.journal;
    this.platform = deps.platform ?? process.platform;
    this.resolveDefaultExePath = deps.resolveDefaultExePath ?? defaultResolveAnnaExePath;
    this.runRegCommand = deps.runRegCommand ?? defaultRunRegCommand;
    this.listProjectRoots = deps.listProjectRoots ?? (() => []);
    mkdirSync(this.pluginsDir, { recursive: true });
  }

  getPluginsDir(): string {
    return this.pluginsDir;
  }

  /** Lists every valid installed plugin under `~/.anna/plugins/<id>/` and reconciles `registry.json`. */
  list(): {
    pluginsDir: string;
    plugins: InstalledPluginPackageDTO[];
    pendingInstallPaths: string[];
  } {
    mkdirSync(this.pluginsDir, { recursive: true });
    const reg = this.readRegistry();
    let dirty = false;
    const foundIds = new Set<string>();
    const plugins: InstalledPluginPackageDTO[] = [];

    let folderNames: string[] = [];
    try {
      folderNames = readdirSync(this.pluginsDir).sort();
    } catch {
      folderNames = [];
    }

    for (const folder of folderNames) {
      if (folder.startsWith(".") || folder === ANNA_PLUGIN_REGISTRY_FILE) continue;
      const dir = join(this.pluginsDir, folder);
      try {
        if (!statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      const manifestPath = join(dir, ANNA_PLUGIN_MANIFEST_FILE);
      if (!existsSync(manifestPath)) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
      } catch {
        continue;
      }
      const v = validatePluginManifest(parsed, { requireHostApp: true });
      if (!v.ok || v.manifest.entry.kind !== "directory") continue;

      const id = v.manifest.id;
      const entryModulePath = join(dir, ...normalizeEntryRelPath(v.manifest.entry.module).split("/"));
      if (!existsSync(entryModulePath)) continue;

      foundIds.add(id);
      let meta = reg.plugins[id];
      if (!meta) {
        const now = Date.now();
        meta = {
          id,
          enabled: true,
          installedAt: now,
          updatedAt: now,
          revision: `${v.manifest.version}-${now.toString(36)}`,
        };
        reg.plugins[id] = meta;
        dirty = true;
      }

      plugins.push({
        id,
        manifest: v.manifest,
        enabled: meta.enabled !== false,
        installDir: dir,
        installedAt: meta.installedAt,
        updatedAt: meta.updatedAt,
        revision: meta.revision,
        ...(meta.sourceFileName ? { sourceFileName: meta.sourceFileName } : {}),
        ...(meta.sourcePath ? { sourcePath: meta.sourcePath } : {}),
        ...(meta.sourceSha256 ? { sourceSha256: meta.sourceSha256 } : {}),
      });
    }

    for (const staleId of Object.keys(reg.plugins)) {
      if (!foundIds.has(staleId)) {
        delete reg.plugins[staleId];
        dirty = true;
      }
    }
    if (dirty) this.writeRegistry(reg);

    plugins.sort((a, b) => a.installedAt - b.installedAt || a.id.localeCompare(b.id));
    const drained = this.pendingInstallPaths.splice(0, this.pendingInstallPaths.length);
    return { pluginsDir: this.pluginsDir, plugins, pendingInstallPaths: drained };
  }

  /** Validates & previews a `.annaplugin` package without modifying disk. */
  inspect(input: PluginPackageInput): PluginPackageInspectResult {
    const validated = this.loadAndValidateArchive(input);
    if (!validated.ok) {
      return {
        ok: false,
        code: validated.code,
        errors: validated.errors,
        ...(validated.fileName ? { fileName: validated.fileName } : {}),
      };
    }
    const existing = this.list().plugins.find((p) => p.id === validated.archive.manifest.id);
    return {
      ok: true,
      manifest: validated.archive.manifest,
      fileName: validated.archive.fileName,
      fileSize: validated.archive.fileSize,
      willUpgrade: Boolean(existing),
      ...(existing ? { existingVersion: existing.manifest.version } : {}),
    };
  }

  /**
   * Validates and atomically installs (or upgrades in place) a `.annaplugin` package into
   * `~/.anna/plugins/<pluginId>/`.
   */
  install(input: PluginPackageInput): PluginPackageInstallResult {
    const validated = this.loadAndValidateArchive(input);
    if (!validated.ok) {
      return { ok: false, code: validated.code, errors: validated.errors };
    }

    const { manifest, entries, fileName, sha256, resolvedSourcePath } = validated.archive;
    if (input.expectedPluginId && manifest.id !== input.expectedPluginId) {
      return {
        ok: false,
        code: "ERR_INVALID_MANIFEST",
        errors: [`插件包 ID（${manifest.id}）与当前插件（${input.expectedPluginId}）不匹配`],
      };
    }
    const pluginId = manifest.id;
    const targetDir = join(this.pluginsDir, pluginId);
    const stageDir = join(this.pluginsDir, `.staging-${pluginId}-${randomUUID().slice(0, 8)}`);
    const backupDir = join(this.pluginsDir, `.backup-${pluginId}-${randomUUID().slice(0, 8)}`);

    const existingList = this.list().plugins;
    const existing = existingList.find((p) => p.id === pluginId);
    let movedBackup = false;

    try {
      mkdirSync(stageDir, { recursive: true });
      for (const entry of entries) {
        const dest = join(stageDir, ...entry.name.split("/"));
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, entry.data);
      }

      if (existsSync(targetDir)) {
        renameSync(targetDir, backupDir);
        movedBackup = true;
      }
      renameSync(stageDir, targetDir);
      if (movedBackup) {
        rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (err) {
      rmSync(stageDir, { recursive: true, force: true });
      if (movedBackup && !existsSync(targetDir) && existsSync(backupDir)) {
        try {
          renameSync(backupDir, targetDir);
        } catch {
          // best-effort rollback
        }
      }
      return {
        ok: false,
        code: "ERR_IO",
        errors: [`Failed to extract plugin '${pluginId}': ${err instanceof Error ? err.message : String(err)}`],
      };
    }

    const now = Date.now();
    const reg = this.readRegistry();
    const prevMeta = reg.plugins[pluginId];
    let nextSourcePath: string | undefined = resolvedSourcePath;
    if (!nextSourcePath) {
      // Picker / zipBase64 install: keep prev sourcePath if it matches the exact same SHA-256,
      // otherwise auto-link if an ANNA-managed project artifact matches the exact SHA-256.
      if (prevMeta?.sourcePath) {
        const prevCand = this.inspectLocalCandidate(prevMeta.sourcePath);
        if (prevCand && prevCand.pluginId === pluginId && prevCand.sha256 === sha256) {
          nextSourcePath = prevCand.filePath;
        }
      }
      if (!nextSourcePath) {
        const discovered = this.discoverProjectCandidates().get(pluginId) ?? [];
        const matched = discovered.find((c) => c.sha256 === sha256);
        if (matched) nextSourcePath = matched.filePath;
      }
    }
    const nextMeta: PersistedRegistryRecord = {
      id: pluginId,
      enabled: prevMeta ? prevMeta.enabled : true,
      installedAt: prevMeta?.installedAt ?? now,
      updatedAt: now,
      revision: `${manifest.version}-${now.toString(36)}-${randomUUID().slice(0, 6)}`,
      sourceFileName: fileName,
      ...(nextSourcePath ? { sourcePath: nextSourcePath } : {}),
      sourceSha256: sha256,
    };
    reg.plugins[pluginId] = nextMeta;
    this.writeRegistry(reg);

    const installed: InstalledPluginPackageDTO = {
      id: pluginId,
      manifest,
      enabled: nextMeta.enabled,
      installDir: targetDir,
      installedAt: nextMeta.installedAt,
      updatedAt: nextMeta.updatedAt,
      revision: nextMeta.revision,
      sourceFileName: fileName,
      ...(nextMeta.sourcePath ? { sourcePath: nextMeta.sourcePath } : {}),
      ...(nextMeta.sourceSha256 ? { sourceSha256: nextMeta.sourceSha256 } : {}),
    };

    this.broadcastPackagesChanged();

    return {
      ok: true,
      plugin: installed,
      replaced: Boolean(existing),
      ...(existing ? { previousVersion: existing.manifest.version } : {}),
    };
  }

  /** Persists enabled/disabled state for an installed plugin. */
  setEnabled(pluginId: string, enabled: boolean): { plugin: InstalledPluginPackageDTO; plugins: InstalledPluginPackageDTO[] } {
    const current = this.list().plugins;
    const target = current.find((p) => p.id === pluginId);
    if (!target) {
      throw new Error(`Installed plugin '${pluginId}' not found`);
    }
    const reg = this.readRegistry();
    const prev = reg.plugins[pluginId];
    reg.plugins[pluginId] = {
      id: pluginId,
      enabled,
      installedAt: prev?.installedAt ?? target.installedAt,
      updatedAt: Date.now(),
      revision: prev?.revision ?? target.revision,
      ...(prev?.sourceFileName ? { sourceFileName: prev.sourceFileName } : {}),
      ...(prev?.sourcePath ? { sourcePath: prev.sourcePath } : {}),
      ...(prev?.sourceSha256 ? { sourceSha256: prev.sourceSha256 } : {}),
    };
    this.writeRegistry(reg);
    const updatedList = this.list().plugins;
    const updated = updatedList.find((p) => p.id === pluginId) ?? { ...target, enabled };
    this.broadcastPackagesChanged(updatedList);
    return { plugin: updated, plugins: updatedList };
  }

  /** Removes `~/.anna/plugins/<pluginId>/` and deletes its registry record. */
  uninstall(pluginId: string): { uninstalled: boolean; pluginId: string; plugins: InstalledPluginPackageDTO[] } {
    const targetDir = join(this.pluginsDir, pluginId);
    const existed = existsSync(targetDir);
    if (existed) {
      rmSync(targetDir, { recursive: true, force: true });
    }
    const reg = this.readRegistry();
    const hadMeta = Boolean(reg.plugins[pluginId]);
    if (hadMeta) {
      delete reg.plugins[pluginId];
      this.writeRegistry(reg);
    }
    const nextList = this.list().plugins;
    this.broadcastPackagesChanged(nextList);
    return { uninstalled: existed || hadMeta, pluginId, plugins: nextList };
  }

  /**
   * Checks whether newer local `.annaplugin` packages exist for installed plugins by comparing
   * SHA-256 digests against each plugin's recorded `sourcePath` and ANNA-managed local project
   * artifact directories (e.g. `dist/plugins/*.annaplugin`). Never mutates disk or user data.
   */
  checkUpdates(pluginId?: string): PluginPackageCheckUpdatesResult {
    const checkedAt = Date.now();
    const allPlugins = this.list().plugins;
    const targets = pluginId ? allPlugins.filter((p) => p.id === pluginId) : allPlugins;
    if (targets.length === 0) {
      return { checkedAt, updates: [] };
    }

    const discoveredById = this.discoverProjectCandidates();
    const updates: PluginPackageUpdateInfoDTO[] = [];

    for (const plugin of targets) {
      const recorded = plugin.sourcePath ? this.inspectLocalCandidate(plugin.sourcePath) : null;
      const validRecorded = recorded && recorded.pluginId === plugin.id ? recorded : null;
      const recordedKey = validRecorded ? normalizePathKey(validRecorded.filePath, this.platform) : null;

      let recordedHasUpdate = false;
      if (validRecorded) {
        if (plugin.sourceSha256) {
          recordedHasUpdate = validRecorded.sha256 !== plugin.sourceSha256;
        } else {
          recordedHasUpdate =
            compareSemver(validRecorded.version, plugin.manifest.version) > 0 ||
            validRecorded.mtimeMs > plugin.updatedAt;
        }
      }

      const discoveredList = (discoveredById.get(plugin.id) ?? []).filter(
        (c) => !recordedKey || normalizePathKey(c.filePath, this.platform) !== recordedKey,
      );
      const bestDiscovered =
        discoveredList.length > 0
          ? [...discoveredList].sort(
              (a, b) => compareSemver(b.version, a.version) || b.mtimeMs - a.mtimeMs,
            )[0]
          : null;

      let chosen: { cand: LocalPackageCandidate; origin: "recorded" | "discovered"; hasUpdate: boolean } | null = null;

      if (validRecorded && recordedHasUpdate) {
        chosen = { cand: validRecorded, origin: "recorded", hasUpdate: true };
        if (bestDiscovered) {
          const discoveredDiffers = plugin.sourceSha256
            ? bestDiscovered.sha256 !== plugin.sourceSha256
            : true;
          if (discoveredDiffers && compareSemver(bestDiscovered.version, validRecorded.version) > 0) {
            chosen = { cand: bestDiscovered, origin: "discovered", hasUpdate: true };
          }
        }
      } else if (bestDiscovered) {
        let discoveredHasUpdate = false;
        if (validRecorded) {
          // Recorded sourcePath is alive and up to date: only flag another path if strictly newer.
          const differs = plugin.sourceSha256 ? bestDiscovered.sha256 !== plugin.sourceSha256 : true;
          discoveredHasUpdate =
            differs &&
            (compareSemver(bestDiscovered.version, plugin.manifest.version) > 0 ||
              bestDiscovered.mtimeMs > plugin.updatedAt + 1000);
        } else if (plugin.sourceSha256) {
          discoveredHasUpdate = bestDiscovered.sha256 !== plugin.sourceSha256;
        } else {
          discoveredHasUpdate =
            compareSemver(bestDiscovered.version, plugin.manifest.version) > 0 ||
            bestDiscovered.mtimeMs > plugin.updatedAt;
        }

        if (discoveredHasUpdate) {
          chosen = { cand: bestDiscovered, origin: "discovered", hasUpdate: true };
        } else if (validRecorded) {
          chosen = { cand: validRecorded, origin: "recorded", hasUpdate: false };
        } else {
          chosen = { cand: bestDiscovered, origin: "discovered", hasUpdate: false };
        }
      } else if (validRecorded) {
        chosen = { cand: validRecorded, origin: "recorded", hasUpdate: false };
      }

      updates.push({
        pluginId: plugin.id,
        installedVersion: plugin.manifest.version,
        ...(plugin.sourceSha256 ? { installedSha256: plugin.sourceSha256 } : {}),
        hasUpdate: chosen?.hasUpdate ?? false,
        ...(chosen
          ? {
              candidatePath: chosen.cand.filePath,
              candidateFileName: chosen.cand.fileName,
              candidateVersion: chosen.cand.version,
              candidateSha256: chosen.cand.sha256,
              candidateMtimeMs: chosen.cand.mtimeMs,
              candidateOrigin: chosen.origin,
            }
          : {}),
      });
    }

    return { checkedAt, updates };
  }

  /**
   * Handles a double-click / `--install-plugin "%1"` install intent forwarded over loopback IPC.
   * When a desktop UI client is already connected, broadcasts `plugin.installRequested` immediately
   * so no second window needs to be launched. Otherwise queues the path for the starting window.
   */
  requestInstallIntent(
    filePath: string,
    desktopClientCount: number,
  ): { delivered: boolean; queued: boolean; clientCount: number } {
    const clean = filePath.trim();
    if (!clean) return { delivered: false, queued: false, clientCount: desktopClientCount };
    const requestedAt = Date.now();
    if (desktopClientCount > 0) {
      this.journal.emitTransient({
        type: "plugin.installRequested",
        payload: { filePath: clean, requestedAt },
      });
      return { delivered: true, queued: false, clientCount: desktopClientCount };
    }
    if (!this.pendingInstallPaths.includes(clean)) {
      this.pendingInstallPaths.push(clean);
      if (this.pendingInstallPaths.length > 16) this.pendingInstallPaths.shift();
    }
    return { delivered: false, queued: true, clientCount: 0 };
  }

  /** Queries current Windows HKCU `.annaplugin` file association status. */
  getAssociationStatus(exePathOverride?: string): PluginFileAssociationStatusDTO {
    const exePath = (exePathOverride?.trim() || this.resolveDefaultExePath()) ?? null;
    if (this.platform !== "win32") {
      return {
        supported: false,
        registered: false,
        extension: ANNA_PLUGIN_FILE_EXT,
        progId: ANNA_PLUGIN_PROG_ID,
        command: null,
        exePath,
      };
    }

    const extQuery = this.runRegCommand(["query", `HKCU\\Software\\Classes\\${ANNA_PLUGIN_FILE_EXT}`, "/ve"]);
    const extProgId = extQuery.ok ? parseRegQueryDefaultValue(extQuery.stdout) : null;
    const cmdQuery = this.runRegCommand([
      "query",
      `HKCU\\Software\\Classes\\${ANNA_PLUGIN_PROG_ID}\\shell\\open\\command`,
      "/ve",
    ]);
    const currentCmd = cmdQuery.ok ? parseRegQueryDefaultValue(cmdQuery.stdout) : null;

    const expectedCmd = exePath ? `"${exePath}" --install-plugin "%1"` : null;
    const registered = Boolean(
      extProgId === ANNA_PLUGIN_PROG_ID &&
        currentCmd &&
        (expectedCmd ? currentCmd.toLowerCase() === expectedCmd.toLowerCase() : currentCmd.includes("--install-plugin")),
    );

    return {
      supported: true,
      registered,
      extension: ANNA_PLUGIN_FILE_EXT,
      progId: ANNA_PLUGIN_PROG_ID,
      command: currentCmd,
      exePath,
    };
  }

  /**
   * Ensures Windows current-user (`HKCU\Software\Classes\.annaplugin`) association points to
   * `"<ANNA.exe>" --install-plugin "%1"`. No administrator privileges required.
   */
  ensureFileAssociation(exePathOverride?: string): PluginFileAssociationStatusDTO {
    const exePath = (exePathOverride?.trim() || this.resolveDefaultExePath()) ?? null;
    if (this.platform !== "win32") {
      return {
        supported: false,
        registered: false,
        extension: ANNA_PLUGIN_FILE_EXT,
        progId: ANNA_PLUGIN_PROG_ID,
        command: null,
        exePath,
      };
    }
    if (!exePath) {
      return {
        supported: true,
        registered: false,
        extension: ANNA_PLUGIN_FILE_EXT,
        progId: ANNA_PLUGIN_PROG_ID,
        command: null,
        exePath: null,
        error: "ANNA.exe path could not be resolved (portable package not active)",
      };
    }

    const command = `"${exePath}" --install-plugin "%1"`;
    const iconValue = `"${exePath}",0`;
    const writes: string[][] = [
      ["add", `HKCU\\Software\\Classes\\${ANNA_PLUGIN_FILE_EXT}`, "/ve", "/t", "REG_SZ", "/d", ANNA_PLUGIN_PROG_ID, "/f"],
      [
        "add",
        `HKCU\\Software\\Classes\\${ANNA_PLUGIN_FILE_EXT}`,
        "/v",
        "Content Type",
        "/t",
        "REG_SZ",
        "/d",
        ANNA_PLUGIN_CONTENT_TYPE,
        "/f",
      ],
      [
        "add",
        `HKCU\\Software\\Classes\\${ANNA_PLUGIN_FILE_EXT}\\OpenWithProgids`,
        "/v",
        ANNA_PLUGIN_PROG_ID,
        "/t",
        "REG_SZ",
        "/d",
        "",
        "/f",
      ],
      ["add", `HKCU\\Software\\Classes\\${ANNA_PLUGIN_PROG_ID}`, "/ve", "/t", "REG_SZ", "/d", "ANNA Plugin Package", "/f"],
      [
        "add",
        `HKCU\\Software\\Classes\\${ANNA_PLUGIN_PROG_ID}\\DefaultIcon`,
        "/ve",
        "/t",
        "REG_SZ",
        "/d",
        iconValue,
        "/f",
      ],
      [
        "add",
        `HKCU\\Software\\Classes\\${ANNA_PLUGIN_PROG_ID}\\shell\\open\\command`,
        "/ve",
        "/t",
        "REG_SZ",
        "/d",
        command,
        "/f",
      ],
    ];

    for (const args of writes) {
      const res = this.runRegCommand(args);
      if (!res.ok) {
        return {
          supported: true,
          registered: false,
          extension: ANNA_PLUGIN_FILE_EXT,
          progId: ANNA_PLUGIN_PROG_ID,
          command: null,
          exePath,
          error: res.stderr.trim() || "Failed to write HKCU file association",
        };
      }
    }

    return {
      supported: true,
      registered: true,
      extension: ANNA_PLUGIN_FILE_EXT,
      progId: ANNA_PLUGIN_PROG_ID,
      command,
      exePath,
    };
  }

  /* ------------------------------------ internals ------------------------------------ */

  private loadAndValidateArchive(
    input: PluginPackageInput,
  ):
    | { ok: true; archive: ValidatedArchive }
    | { ok: false; code: PluginPackageErrorCode; errors: string[]; fileName?: string } {
    const fileName = input.fileName?.trim() || (input.filePath ? basename(input.filePath) : "plugin.annaplugin");

    // Enforce `.annaplugin` suffix whenever a file name or file path is provided
    if (input.filePath && !isAnnaPluginFileName(input.filePath)) {
      return {
        ok: false,
        code: "ERR_INVALID_EXTENSION",
        errors: [`仅支持 ${ANNA_PLUGIN_FILE_EXT} 格式的插件包（当前文件：${fileName}）`],
        fileName,
      };
    }
    if (input.fileName && !isAnnaPluginFileName(input.fileName)) {
      return {
        ok: false,
        code: "ERR_INVALID_EXTENSION",
        errors: [`仅支持 ${ANNA_PLUGIN_FILE_EXT} 格式的插件包（当前文件：${fileName}）`],
        fileName,
      };
    }

    let bytes: Uint8Array;
    let resolvedSourcePath: string | undefined;
    try {
      if (input.zipBase64) {
        const cleaned = input.zipBase64.replace(/^data:[^,]+,/, "");
        const buf = Buffer.from(cleaned, "base64");
        bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        if (input.filePath?.trim()) {
          resolvedSourcePath = resolve(input.filePath.trim());
        }
      } else if (input.filePath) {
        const abs = resolve(input.filePath);
        if (!existsSync(abs)) {
          return { ok: false, code: "ERR_IO", errors: [`插件包文件不存在：${abs}`], fileName };
        }
        const raw = readFileSync(abs);
        bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        resolvedSourcePath = abs;
      } else {
        return { ok: false, code: "ERR_IO", errors: ["未提供插件包路径或内容"], fileName };
      }
    } catch (err) {
      return {
        ok: false,
        code: "ERR_IO",
        errors: [`读取插件包失败：${err instanceof Error ? err.message : String(err)}`],
        fileName,
      };
    }

    const sha256 = sha256Hex(bytes);

    let entries: ZipEntry[];
    try {
      entries = parseZipEntries(bytes);
    } catch (err) {
      return {
        ok: false,
        code: "ERR_INVALID_ARCHIVE",
        errors: [`无效的 .annaplugin 压缩包：${err instanceof Error ? err.message : String(err)}`],
        fileName,
      };
    }

    const entryMap = new Map<string, ZipEntry>();
    for (const e of entries) {
      entryMap.set(e.name.toLowerCase(), e);
    }

    const manifestEntry = entryMap.get(ANNA_PLUGIN_MANIFEST_FILE);
    if (!manifestEntry) {
      return {
        ok: false,
        code: "ERR_MISSING_MANIFEST",
        errors: [`插件包根目录缺少 ${ANNA_PLUGIN_MANIFEST_FILE}`],
        fileName,
      };
    }

    let parsedManifest: unknown;
    try {
      parsedManifest = JSON.parse(Buffer.from(manifestEntry.data).toString("utf8"));
    } catch {
      return {
        ok: false,
        code: "ERR_INVALID_MANIFEST",
        errors: [`${ANNA_PLUGIN_MANIFEST_FILE} 不是合法的 JSON`],
        fileName,
      };
    }

    // Explicit hostApp guard first so cross-NSH-app mistakes always surface a dedicated error code
    const rawObj = parsedManifest && typeof parsedManifest === "object" && !Array.isArray(parsedManifest)
      ? (parsedManifest as Record<string, unknown>)
      : null;
    if (!rawObj || rawObj.hostApp !== ANNA_PLUGIN_HOST_APP) {
      const actual = rawObj && "hostApp" in rawObj ? String(rawObj.hostApp) : "<missing>";
      return {
        ok: false,
        code: "ERR_HOST_APP_MISMATCH",
        errors: [
          `不兼容的宿主应用：插件声明 hostApp="${actual}"，但 ANNA 仅允许安装 hostApp="${ANNA_PLUGIN_HOST_APP}" 的插件包`,
        ],
        fileName,
      };
    }

    const v = validatePluginManifest(parsedManifest, { requireHostApp: true });
    if (!v.ok) {
      return {
        ok: false,
        code: "ERR_INVALID_MANIFEST",
        errors: v.errors,
        fileName,
      };
    }

    const manifest = v.manifest;
    if (manifest.entry.kind !== "directory") {
      return {
        ok: false,
        code: "ERR_INVALID_MANIFEST",
        errors: ["外部插件包 entry.kind 必须为 'directory'"],
        fileName,
      };
    }

    const entryRel = normalizeEntryRelPath(manifest.entry.module);
    if (!entryMap.has(entryRel.toLowerCase())) {
      return {
        ok: false,
        code: "ERR_MISSING_ENTRY",
        errors: [`插件包缺少入口模块文件：${manifest.entry.module}`],
        fileName,
      };
    }

    if (manifest.icon.kind === "svg") {
      const iconPaths = [manifest.icon.src, manifest.icon.smSrc, manifest.icon.darkSrc, manifest.icon.smDarkSrc]
        .filter((s): s is string => typeof s === "string" && s.length > 0 && !/^(data:|https?:|file:\/\/)/i.test(s));
      for (const relIcon of iconPaths) {
        const norm = normalizeEntryRelPath(relIcon);
        if (!entryMap.has(norm.toLowerCase())) {
          return {
            ok: false,
            code: "ERR_MISSING_ENTRY",
            errors: [`插件包缺少图标资源文件：${relIcon}`],
            fileName,
          };
        }
      }
    }

    return {
      ok: true,
      archive: {
        manifest,
        entries,
        fileName,
        fileSize: bytes.byteLength,
        sha256,
        ...(resolvedSourcePath ? { resolvedSourcePath } : {}),
      },
    };
  }

  private inspectLocalCandidate(filePath: string): LocalPackageCandidate | null {
    const clean = filePath.trim();
    if (!clean || !isAnnaPluginFileName(clean)) return null;
    const abs = resolve(clean);
    let st;
    try {
      if (!existsSync(abs)) return null;
      st = statSync(abs);
      if (!st.isFile() || st.size <= 0 || st.size > MAX_SCAN_ARCHIVE_BYTES) return null;
    } catch {
      return null;
    }
    let bytes: Uint8Array;
    try {
      const raw = readFileSync(abs);
      bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    } catch {
      return null;
    }
    const sha256 = sha256Hex(bytes);
    let meta = this.archiveManifestCache.get(sha256);
    if (meta === undefined) {
      meta = this.extractManifestSummaryFromBytes(bytes);
      if (this.archiveManifestCache.size >= ARCHIVE_MANIFEST_CACHE_MAX) {
        const oldest = this.archiveManifestCache.keys().next().value;
        if (oldest !== undefined) this.archiveManifestCache.delete(oldest);
      }
      this.archiveManifestCache.set(sha256, meta);
    }
    if (!meta) return null;
    return {
      filePath: abs,
      fileName: basename(abs),
      pluginId: meta.id,
      version: meta.version,
      sha256,
      mtimeMs: st.mtimeMs,
    };
  }

  private extractManifestSummaryFromBytes(bytes: Uint8Array): { id: string; version: string } | null {
    try {
      const entries = parseZipEntries(bytes);
      const manifestEntry = entries.find((e) => e.name.toLowerCase() === ANNA_PLUGIN_MANIFEST_FILE);
      if (!manifestEntry) return null;
      const parsed = JSON.parse(Buffer.from(manifestEntry.data).toString("utf8")) as unknown;
      const rawObj =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      if (!rawObj || rawObj.hostApp !== ANNA_PLUGIN_HOST_APP) return null;
      const v = validatePluginManifest(parsed, { requireHostApp: true });
      if (!v.ok || v.manifest.entry.kind !== "directory") return null;
      const entryRel = normalizeEntryRelPath(v.manifest.entry.module).toLowerCase();
      if (!entries.some((e) => e.name.toLowerCase() === entryRel)) return null;
      return { id: v.manifest.id, version: v.manifest.version };
    } catch {
      return null;
    }
  }

  private discoverProjectCandidates(): Map<string, LocalPackageCandidate[]> {
    const byId = new Map<string, LocalPackageCandidate[]>();
    const roots = this.listProjectRoots();
    if (roots.length === 0) return byId;

    const seenDirs = new Set<string>();
    const seenFiles = new Set<string>();
    const subDirs = [
      ["dist", "plugins"],
      ["dist"],
      ["releases"],
      [],
    ];

    for (const rawRoot of roots) {
      const trimmed = rawRoot?.trim();
      if (!trimmed) continue;
      const absRoot = resolve(trimmed);
      for (const rel of subDirs) {
        const dir = rel.length > 0 ? join(absRoot, ...rel) : absRoot;
        const dirKey = normalizePathKey(dir, this.platform);
        if (seenDirs.has(dirKey)) continue;
        seenDirs.add(dirKey);

        let names: string[];
        try {
          if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
          names = readdirSync(dir);
        } catch {
          continue;
        }
        for (const name of names) {
          if (!isAnnaPluginFileName(name)) continue;
          const filePath = join(dir, name);
          const fileKey = normalizePathKey(filePath, this.platform);
          if (seenFiles.has(fileKey)) continue;
          seenFiles.add(fileKey);

          const cand = this.inspectLocalCandidate(filePath);
          if (!cand) continue;
          const bucket = byId.get(cand.pluginId);
          if (bucket) bucket.push(cand);
          else byId.set(cand.pluginId, [cand]);
        }
      }
    }
    return byId;
  }

  private readRegistry(): PersistedRegistryFile {
    try {
      if (existsSync(this.registryPath)) {
        const parsed = JSON.parse(readFileSync(this.registryPath, "utf8")) as Partial<PersistedRegistryFile>;
        if (parsed && typeof parsed === "object" && parsed.plugins && typeof parsed.plugins === "object") {
          return { version: 1, plugins: { ...parsed.plugins } };
        }
      }
    } catch {
      // fall back to fresh registry
    }
    return { version: 1, plugins: {} };
  }

  private writeRegistry(reg: PersistedRegistryFile): void {
    mkdirSync(this.pluginsDir, { recursive: true });
    const tmp = `${this.registryPath}.tmp-${randomUUID().slice(0, 8)}`;
    writeFileSync(tmp, JSON.stringify(reg, null, 2) + "\n", "utf8");
    renameSync(tmp, this.registryPath);
  }

  private broadcastPackagesChanged(plugins?: InstalledPluginPackageDTO[]): void {
    const list = plugins ?? this.list().plugins;
    this.journal.emitTransient({
      type: "plugin.packagesChanged",
      payload: { pluginsDir: this.pluginsDir, plugins: list },
    });
  }
}
