/**
 * Desktop bridge to Daemon `.annaplugin` package management (`plugin.package.*`,
 * `plugin.association.*`, and `plugin.packagesChanged` / `plugin.installRequested` events).
 *
 * Demo / headless test mode ships with an in-memory mock implementation that validates
 * `hostApp === "anna"` and supports full inspect / install / upgrade / enable / uninstall flows
 * without touching disk or Windows registry.
 */
import {
  ANNA_PLUGIN_FILE_EXT,
  ANNA_PLUGIN_HOST_APP,
  isAnnaPluginFileName,
  validatePluginManifest,
  type AnnaPluginManifest,
  type InstalledPluginPackageDTO,
  type PluginFileAssociationStatusDTO,
  type PluginPackageCheckUpdatesResult,
  type PluginPackageInspectResult,
  type PluginPackageInstallResult,
  type PluginPackageUpdateInfoDTO,
} from "../../../../packages/shared/src/plugin-protocol";

export interface PluginPackageSourceInput {
  filePath?: string;
  fileName?: string;
  zipBase64?: string;
  expectedPluginId?: string;
}

export type PluginPackageBackendEvent =
  | { kind: "packagesChanged"; pluginsDir: string; plugins: InstalledPluginPackageDTO[] }
  | { kind: "installRequested"; filePath: string; requestedAt: number };

export interface PluginPackageBackend {
  available(): boolean;
  list(): Promise<{ pluginsDir: string; plugins: InstalledPluginPackageDTO[]; pendingInstallPaths: string[] }>;
  inspect(input: PluginPackageSourceInput): Promise<PluginPackageInspectResult>;
  install(input: PluginPackageSourceInput): Promise<PluginPackageInstallResult>;
  checkUpdates(pluginId?: string): Promise<PluginPackageCheckUpdatesResult>;
  setEnabled(pluginId: string, enabled: boolean): Promise<{ plugin: InstalledPluginPackageDTO; plugins: InstalledPluginPackageDTO[] }>;
  uninstall(pluginId: string): Promise<{ uninstalled: boolean; pluginId: string; plugins: InstalledPluginPackageDTO[] }>;
  getAssociationStatus(exePath?: string): Promise<PluginFileAssociationStatusDTO>;
  ensureFileAssociation(exePath?: string): Promise<PluginFileAssociationStatusDTO>;
  subscribe(listener: (ev: PluginPackageBackendEvent) => void): () => void;
}

export interface PluginPackageBridge extends PluginPackageBackend {
  /** Feeds a daemon `anna.event`; returns `true` when consumed as a plugin package event. */
  ingestServerEvent(type: string, payload: unknown): boolean;
}

export interface PluginFileDropPayload {
  uris?: string[];
  files?: Array<{ file: File | null; name: string; type?: string; size?: number; status?: string }>;
}

type PluginDropHandler = (payload: PluginFileDropPayload) => Promise<boolean> | boolean;
let activePluginDropHandler: PluginDropHandler | null = null;

/** Registers the active workbench's `.annaplugin` drop handler (used by nested drop targets like ChatView). */
export function registerPluginFileDropHandler(handler: PluginDropHandler): () => void {
  activePluginDropHandler = handler;
  return () => {
    if (activePluginDropHandler === handler) activePluginDropHandler = null;
  };
}

/** Returns `true` if `payload` contains any `.annaplugin` URI or file. */
export function hasAnnaPluginDrop(payload: PluginFileDropPayload): boolean {
  if (payload.uris?.some((u) => isAnnaPluginFileName(u))) return true;
  if (payload.files?.some((f) => Boolean(f?.name && isAnnaPluginFileName(f.name)))) return true;
  return false;
}

/** Routes a dropped `.annaplugin` payload to the active plugin installer (`true` if intercepted). */
export function tryHandlePluginFileDrop(payload: PluginFileDropPayload): boolean {
  if (!hasAnnaPluginDrop(payload) || !activePluginDropHandler) return false;
  void activePluginDropHandler(payload);
  return true;
}

export function createDaemonPluginPackageBridge(deps: {
  callRpc: <T>(method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>;
  connected: () => boolean;
}): PluginPackageBridge {
  const listeners = new Set<(ev: PluginPackageBackendEvent) => void>();
  const emit = (ev: PluginPackageBackendEvent) => {
    for (const l of [...listeners]) {
      try {
        l(ev);
      } catch (err) {
        console.warn("[plugin-packages] listener threw", err);
      }
    }
  };

  return {
    available: deps.connected,
    list: () => deps.callRpc("plugin.package.list", {}),
    inspect: (input) =>
      deps.callRpc("plugin.package.inspect", {
        ...(input.filePath ? { filePath: input.filePath } : {}),
        ...(input.fileName ? { fileName: input.fileName } : {}),
        ...(input.zipBase64 ? { zipBase64: input.zipBase64 } : {}),
      }),
    install: (input) =>
      deps.callRpc(
        "plugin.package.install",
        {
          ...(input.filePath ? { filePath: input.filePath } : {}),
          ...(input.fileName ? { fileName: input.fileName } : {}),
          ...(input.zipBase64 ? { zipBase64: input.zipBase64 } : {}),
          ...(input.expectedPluginId ? { expectedPluginId: input.expectedPluginId } : {}),
        },
        20_000,
      ),
    checkUpdates: (pluginId) =>
      deps.callRpc("plugin.package.checkUpdates", pluginId ? { pluginId } : {}),
    setEnabled: (pluginId, enabled) => deps.callRpc("plugin.package.setEnabled", { pluginId, enabled }),
    uninstall: (pluginId) => deps.callRpc("plugin.package.uninstall", { pluginId }),
    getAssociationStatus: (exePath) =>
      deps.callRpc("plugin.association.status", exePath ? { exePath } : {}),
    ensureFileAssociation: (exePath) =>
      deps.callRpc("plugin.association.ensure", exePath ? { exePath } : {}),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ingestServerEvent(type, payload): boolean {
      if (type !== "plugin.packagesChanged" && type !== "plugin.installRequested") return false;
      const p = (payload ?? {}) as Record<string, unknown>;
      if (type === "plugin.packagesChanged" && Array.isArray(p.plugins)) {
        emit({
          kind: "packagesChanged",
          pluginsDir: typeof p.pluginsDir === "string" ? p.pluginsDir : "~/.anna/plugins",
          plugins: p.plugins as InstalledPluginPackageDTO[],
        });
        return true;
      }
      if (type === "plugin.installRequested" && typeof p.filePath === "string") {
        emit({
          kind: "installRequested",
          filePath: p.filePath,
          requestedAt: typeof p.requestedAt === "number" ? p.requestedAt : Date.now(),
        });
        return true;
      }
      return true;
    },
  };
}

function mockDigestHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * In-memory mock bridge for demo mode and headless `nsh test`.
 * Accepts JSON-encoded mock `.annaplugin` payloads (or seeded packages keyed by `filePath` / `fileName`)
 * while enforcing the exact same `hostApp === "anna"` & extension checks as the daemon.
 */
export function createMockPluginPackageBridge(seed?: {
  plugins?: InstalledPluginPackageDTO[];
  mockPackages?: Record<string, unknown>;
  associated?: boolean;
}): PluginPackageBridge & {
  registerMockPackage(pathOrName: string, manifest: unknown, contentHash?: string): void;
  emitInstallRequest(filePath: string): void;
} {
  const pluginsDir = "/memory/.anna/plugins";
  const installed = new Map<string, InstalledPluginPackageDTO>();
  for (const p of seed?.plugins ?? []) installed.set(p.id, { ...p });
  const mockPkgs = new Map<string, { raw: unknown; hash: string }>();
  for (const [k, raw] of Object.entries(seed?.mockPackages ?? {})) {
    mockPkgs.set(k, { raw, hash: mockDigestHex(JSON.stringify(raw ?? {})) });
  }
  let associated = seed?.associated ?? true;
  let seq = 0;
  const listeners = new Set<(ev: PluginPackageBackendEvent) => void>();

  const emit = (ev: PluginPackageBackendEvent) => {
    for (const l of [...listeners]) {
      try {
        l(ev);
      } catch {
        // ignore
      }
    }
  };
  const snapshot = () => [...installed.values()].sort((a, b) => a.installedAt - b.installedAt);

  const resolveRawManifest = (
    input: PluginPackageSourceInput,
  ): { fileName: string; raw: unknown; size: number; hash: string; sourcePath?: string } | { error: PluginPackageInspectResult } => {
    const fileName = input.fileName ?? input.filePath?.split(/[\\/]/).pop() ?? "plugin.annaplugin";
    if ((input.filePath && !isAnnaPluginFileName(input.filePath)) || (input.fileName && !isAnnaPluginFileName(input.fileName))) {
      return {
        error: {
          ok: false,
          code: "ERR_INVALID_EXTENSION",
          errors: [`仅支持 ${ANNA_PLUGIN_FILE_EXT} 格式的插件包（当前文件：${fileName}）`],
          fileName,
        },
      };
    }
    if (input.filePath && mockPkgs.has(input.filePath)) {
      const entry = mockPkgs.get(input.filePath)!;
      return { fileName, raw: entry.raw, size: JSON.stringify(entry.raw ?? {}).length, hash: entry.hash, sourcePath: input.filePath };
    }
    if (mockPkgs.has(fileName)) {
      const entry = mockPkgs.get(fileName)!;
      return { fileName, raw: entry.raw, size: JSON.stringify(entry.raw ?? {}).length, hash: entry.hash, sourcePath: input.filePath };
    }
    if (input.zipBase64) {
      try {
        const text = atob(input.zipBase64.replace(/^data:[^,]+,/, ""));
        const raw = JSON.parse(text) as unknown;
        return { fileName, raw, size: text.length, hash: mockDigestHex(text), sourcePath: input.filePath };
      } catch {
        return {
          error: {
            ok: false,
            code: "ERR_INVALID_ARCHIVE",
            errors: ["无效的 .annaplugin 压缩包"],
            fileName,
          },
        };
      }
    }
    return {
      error: {
        ok: false,
        code: "ERR_IO",
        errors: [`插件包文件不存在：${input.filePath ?? fileName}`],
        fileName,
      },
    };
  };

  const inspectSync = (
    input: PluginPackageSourceInput,
  ): PluginPackageInspectResult & { _hash?: string; _sourcePath?: string } => {
    const resolved = resolveRawManifest(input);
    if ("error" in resolved) return resolved.error;
    const rawObj = resolved.raw && typeof resolved.raw === "object" && !Array.isArray(resolved.raw)
      ? (resolved.raw as Record<string, unknown>)
      : null;
    if (!rawObj || rawObj.hostApp !== ANNA_PLUGIN_HOST_APP) {
      const actual = rawObj && "hostApp" in rawObj ? String(rawObj.hostApp) : "<missing>";
      return {
        ok: false,
        code: "ERR_HOST_APP_MISMATCH",
        errors: [`不兼容的宿主应用：插件声明 hostApp="${actual}"，但 ANNA 仅允许安装 hostApp="${ANNA_PLUGIN_HOST_APP}" 的插件包`],
        fileName: resolved.fileName,
      };
    }
    const v = validatePluginManifest(resolved.raw, { requireHostApp: true });
    if (!v.ok) {
      return { ok: false, code: "ERR_INVALID_MANIFEST", errors: v.errors, fileName: resolved.fileName };
    }
    const existing = installed.get(v.manifest.id);
    return {
      ok: true,
      manifest: v.manifest as AnnaPluginManifest,
      fileName: resolved.fileName,
      fileSize: resolved.size,
      willUpgrade: Boolean(existing),
      ...(existing ? { existingVersion: existing.manifest.version } : {}),
      _hash: resolved.hash,
      _sourcePath: resolved.sourcePath,
    };
  };

  const checkUpdatesSync = (pluginId?: string): PluginPackageCheckUpdatesResult => {
    const checkedAt = Date.now();
    const list = pluginId ? snapshot().filter((p) => p.id === pluginId) : snapshot();
    const updates: PluginPackageUpdateInfoDTO[] = [];

    for (const pkg of list) {
      let chosen: {
        path: string;
        version: string;
        hash: string;
        origin: "recorded" | "discovered";
        hasUpdate: boolean;
      } | null = null;

      if (pkg.sourcePath && mockPkgs.has(pkg.sourcePath)) {
        const inspected = inspectSync({ filePath: pkg.sourcePath });
        if (inspected.ok && inspected.manifest.id === pkg.id) {
          const hash = inspected._hash ?? "";
          const hasUpdate = pkg.sourceSha256 ? hash !== pkg.sourceSha256 : inspected.manifest.version !== pkg.manifest.version;
          chosen = {
            path: pkg.sourcePath,
            version: inspected.manifest.version,
            hash,
            origin: "recorded",
            hasUpdate,
          };
        }
      }

      if (!chosen || !chosen.hasUpdate) {
        for (const [key] of mockPkgs.entries()) {
          if (!isAnnaPluginFileName(key) || key === pkg.sourcePath) continue;
          const inspected = inspectSync({ filePath: key });
          if (!inspected.ok || inspected.manifest.id !== pkg.id) continue;
          const hash = inspected._hash ?? "";
          const hasUpdate = pkg.sourceSha256 ? hash !== pkg.sourceSha256 : inspected.manifest.version !== pkg.manifest.version;
          if (!chosen && hasUpdate) {
            chosen = { path: key, version: inspected.manifest.version, hash, origin: "discovered", hasUpdate: true };
            break;
          }
          if (!chosen) {
            chosen = { path: key, version: inspected.manifest.version, hash, origin: "discovered", hasUpdate: false };
          }
        }
      }

      updates.push({
        pluginId: pkg.id,
        installedVersion: pkg.manifest.version,
        ...(pkg.sourceSha256 ? { installedSha256: pkg.sourceSha256 } : {}),
        hasUpdate: chosen?.hasUpdate ?? false,
        ...(chosen
          ? {
              candidatePath: chosen.path,
              candidateFileName: chosen.path.split(/[\\/]/).pop(),
              candidateVersion: chosen.version,
              candidateSha256: chosen.hash,
              candidateOrigin: chosen.origin,
            }
          : {}),
      });
    }

    return { checkedAt, updates };
  };

  return {
    available: () => true,
    list: async () => ({ pluginsDir, plugins: snapshot(), pendingInstallPaths: [] }),
    inspect: async (input) => {
      const res = inspectSync(input);
      if (!res.ok) return res;
      const { _hash: _h, _sourcePath: _sp, ...pub } = res;
      return pub;
    },
    install: async (input): Promise<PluginPackageInstallResult> => {
      const prev = inspectSync(input);
      if (!prev.ok) return { ok: false, code: prev.code, errors: prev.errors };
      if (input.expectedPluginId && prev.manifest.id !== input.expectedPluginId) {
        return {
          ok: false,
          code: "ERR_INVALID_MANIFEST",
          errors: [`插件包 ID（${prev.manifest.id}）与当前插件（${input.expectedPluginId}）不匹配`],
        };
      }
      const existing = installed.get(prev.manifest.id);
      const now = Date.now();
      let nextSourcePath = prev._sourcePath;
      if (!nextSourcePath && existing?.sourcePath) {
        const rec = mockPkgs.get(existing.sourcePath);
        if (rec && rec.hash === prev._hash) nextSourcePath = existing.sourcePath;
      }
      const dto: InstalledPluginPackageDTO = {
        id: prev.manifest.id,
        manifest: prev.manifest,
        enabled: existing ? existing.enabled : true,
        installDir: `${pluginsDir}/${prev.manifest.id}`,
        installedAt: existing?.installedAt ?? now,
        updatedAt: now,
        revision: `${prev.manifest.version}-mock-${++seq}`,
        sourceFileName: prev.fileName,
        ...(nextSourcePath ? { sourcePath: nextSourcePath } : {}),
        ...(prev._hash ? { sourceSha256: prev._hash } : {}),
      };
      installed.set(dto.id, dto);
      emit({ kind: "packagesChanged", pluginsDir, plugins: snapshot() });
      return {
        ok: true,
        plugin: dto,
        replaced: Boolean(existing),
        ...(existing ? { previousVersion: existing.manifest.version } : {}),
      };
    },
    checkUpdates: async (pluginId) => checkUpdatesSync(pluginId),
    setEnabled: async (pluginId, enabled) => {
      const cur = installed.get(pluginId);
      if (!cur) throw new Error(`unknown plugin '${pluginId}'`);
      const next = { ...cur, enabled, updatedAt: Date.now() };
      installed.set(pluginId, next);
      const list = snapshot();
      emit({ kind: "packagesChanged", pluginsDir, plugins: list });
      return { plugin: next, plugins: list };
    },
    uninstall: async (pluginId) => {
      const had = installed.delete(pluginId);
      const list = snapshot();
      emit({ kind: "packagesChanged", pluginsDir, plugins: list });
      return { uninstalled: had, pluginId, plugins: list };
    },
    getAssociationStatus: async () => ({
      supported: true,
      registered: associated,
      extension: ANNA_PLUGIN_FILE_EXT,
      progId: "ANNA.PluginPackage",
      command: associated ? `"C:\\Program Files\\ANNA\\ANNA.exe" --install-plugin "%1"` : null,
      exePath: "C:\\Program Files\\ANNA\\ANNA.exe",
    }),
    ensureFileAssociation: async () => {
      associated = true;
      return {
        supported: true,
        registered: true,
        extension: ANNA_PLUGIN_FILE_EXT,
        progId: "ANNA.PluginPackage",
        command: `"C:\\Program Files\\ANNA\\ANNA.exe" --install-plugin "%1"`,
        exePath: "C:\\Program Files\\ANNA\\ANNA.exe",
      };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ingestServerEvent: () => false,
    registerMockPackage(pathOrName, manifest, contentHash) {
      mockPkgs.set(pathOrName, {
        raw: manifest,
        hash: contentHash ?? mockDigestHex(JSON.stringify(manifest ?? {})),
      });
    },
    emitInstallRequest(filePath) {
      emit({ kind: "installRequested", filePath, requestedAt: Date.now() });
    },
  };
}
