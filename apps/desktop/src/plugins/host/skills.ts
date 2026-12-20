/**
 * Host 2.0 · plugin skills channel. Turns the app's `PluginSkillsBackend` (daemon RPC `skills.*`
 * + store `skillsCatalog` signal + right-pane reader opener) into the capability-guarded per-instance
 * `host.skills` API consumed by skills-management plugins such as SkillBro.
 */
import type {
  SkillCatalogEntryDTO,
  SkillCatalogSnapshotDTO,
  SkillDetailDTO,
  SkillGroupDTO,
  SkillImportPreviewResultDTO,
  SkillReloadResultDTO,
  SkillUpdateCheckItemDTO,
} from "../../../../../packages/shared/src/skills";
import {
  PluginHostError,
  type AnnaPluginSkillsApi,
  type PluginSkillAdoptExternalInput,
  type PluginSkillCreateInput,
  type PluginSkillGroupCreateInput,
  type PluginSkillGroupUpdateInput,
  type PluginSkillImportInput,
  type PluginSkillImportPreviewInput,
  type PluginSkillOpenMdInput,
  type PluginSkillUpdateInput,
  type Unsubscribe,
} from "../sdk/types";

/** App-side backend contract (implemented by `client/pluginSkillsBridge.ts`). */
export interface PluginSkillsBackend {
  /** `false` when the daemon is unreachable and no mock/demo backend is active. */
  available(): boolean;
  /** Reactive current skills catalog snapshot (null until first load). */
  getCatalog(): SkillCatalogSnapshotDTO | null;
  refreshCatalog(options?: {
    projectId?: string;
    force?: boolean;
    staleTimeMs?: number;
  }): Promise<SkillCatalogSnapshotDTO | null>;
  subscribeCatalog(listener: (snapshot: SkillCatalogSnapshotDTO) => void): Unsubscribe;
  inspect(skillId: string, projectId?: string): Promise<SkillDetailDTO>;
  create(
    input: PluginSkillCreateInput,
  ): Promise<{ created: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }>;
  update(
    input: PluginSkillUpdateInput,
  ): Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }>;
  delete(skillId: string): Promise<{
    deletedId: string;
    trashPath: string;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  previewImport(input: PluginSkillImportPreviewInput): Promise<SkillImportPreviewResultDTO>;
  import(
    input: PluginSkillImportInput,
  ): Promise<{ imported: SkillCatalogEntryDTO[]; catalog: SkillCatalogSnapshotDTO }>;
  adoptExternal(input: PluginSkillAdoptExternalInput): Promise<{
    adopted: SkillCatalogEntryDTO;
    reclaimedBytes: number;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  sync(skillId?: string): Promise<{
    repairedLinks: number;
    removedDangling: number;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  reload(options?: { skillId?: string; forceRefresh?: boolean }): Promise<SkillReloadResultDTO>;
  checkUpdates(skillId?: string): Promise<{ checked: number; updates: SkillUpdateCheckItemDTO[] }>;
  upgrade(skillId: string): Promise<{
    upgraded: SkillCatalogEntryDTO;
    previousSha256: string;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  setWatchLease(active: boolean, leaseMs?: number): Promise<void>;
  listGroups(): Promise<SkillGroupDTO[]>;
  createGroup(
    input: PluginSkillGroupCreateInput,
  ): Promise<{ group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO }>;
  updateGroup(
    input: PluginSkillGroupUpdateInput,
  ): Promise<{ group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO }>;
  deleteGroup(
    groupId: string,
  ): Promise<{ deletedId: string; catalog: SkillCatalogSnapshotDTO }>;
  setTags(
    skillId: string,
    tags: string[],
  ): Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }>;
  openSkillMd(path: string, title?: string): Promise<boolean>;
  openInIde(canonicalPath: string): Promise<void>;
  revealFolder(canonicalPath: string): Promise<void>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function requireNonEmpty(value: string | undefined | null, label: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    throw new PluginHostError("ERR_INVALID", `${label} is required`);
  }
  return trimmed;
}

/** Builds the capability-guarded `host.skills` API for one live plugin instance. */
export function createSkillsApi(opts: {
  backend: () => PluginSkillsBackend | null;
  need: () => void;
  trackCleanup?: (off: Unsubscribe) => void;
}): AnnaPluginSkillsApi {
  const backendOrThrow = (): PluginSkillsBackend => {
    opts.need();
    const b = opts.backend();
    if (!b) throw new PluginHostError("ERR_UNAVAILABLE", "this host provides no skills bridge");
    return b;
  };
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PluginHostError) throw err;
      throw new PluginHostError("ERR_IO", errorMessage(err));
    }
  };

  return {
    available: () => {
      try {
        opts.need();
      } catch {
        return false;
      }
      const b = opts.backend();
      return Boolean(b && b.available());
    },
    getCatalog: () => {
      opts.need();
      return opts.backend()?.getCatalog() ?? null;
    },
    refreshCatalog: (options) => wrap(() => backendOrThrow().refreshCatalog(options)),
    onCatalogChange: (listener) => {
      opts.need();
      const b = opts.backend();
      if (!b) return () => {};
      const off = b.subscribeCatalog(listener);
      opts.trackCleanup?.(off);
      return off;
    },
    inspect: (skillId, projectId) =>
      wrap(() => backendOrThrow().inspect(requireNonEmpty(skillId, "skillId"), projectId)),
    create: (input) =>
      wrap(() => {
        const b = backendOrThrow();
        const name = requireNonEmpty(input?.name, "name");
        const description = requireNonEmpty(input?.description, "description");
        return b.create({ ...input, name, description, bodyMd: input.bodyMd ?? "" });
      }),
    update: (input) =>
      wrap(() => {
        const b = backendOrThrow();
        const skillId = requireNonEmpty(input?.skillId, "skillId");
        return b.update({ ...input, skillId });
      }),
    delete: (skillId) =>
      wrap(() => backendOrThrow().delete(requireNonEmpty(skillId, "skillId"))),
    previewImport: (input) =>
      wrap(() => {
        const b = backendOrThrow();
        const source = requireNonEmpty(input?.source, "source");
        return b.previewImport({ ...input, source });
      }),
    import: (input) =>
      wrap(() => {
        const b = backendOrThrow();
        const source = requireNonEmpty(input?.source, "source");
        return b.import({ ...input, source });
      }),
    adoptExternal: (input) =>
      wrap(() => {
        const b = backendOrThrow();
        const skillId = requireNonEmpty(input?.skillId, "skillId");
        return b.adoptExternal({ ...input, skillId });
      }),
    sync: (skillId) =>
      wrap(() =>
        backendOrThrow().sync(
          typeof skillId === "string" && skillId.trim() ? skillId.trim() : undefined,
        ),
      ),
    reload: (options) => wrap(() => backendOrThrow().reload(options)),
    checkUpdates: (skillId) =>
      wrap(() =>
        backendOrThrow().checkUpdates(
          typeof skillId === "string" && skillId.trim() ? skillId.trim() : undefined,
        ),
      ),
    upgrade: (skillId) =>
      wrap(() => backendOrThrow().upgrade(requireNonEmpty(skillId, "skillId"))),
    setWatchLease: (active, leaseMs) =>
      wrap(() => backendOrThrow().setWatchLease(Boolean(active), leaseMs)),
    listGroups: () => wrap(() => backendOrThrow().listGroups()),
    createGroup: (input) =>
      wrap(() => {
        const b = backendOrThrow();
        const name = requireNonEmpty(input?.name, "group name");
        return b.createGroup({ ...input, name });
      }),
    updateGroup: (input) =>
      wrap(() => {
        const b = backendOrThrow();
        const groupId = requireNonEmpty(input?.groupId, "groupId");
        return b.updateGroup({ ...input, groupId });
      }),
    deleteGroup: (groupId) =>
      wrap(() => backendOrThrow().deleteGroup(requireNonEmpty(groupId, "groupId"))),
    setTags: (skillId, tags) =>
      wrap(() => {
        const b = backendOrThrow();
        const cleanId = requireNonEmpty(skillId, "skillId");
        if (!Array.isArray(tags)) {
          throw new PluginHostError("ERR_INVALID", "tags must be an array of strings");
        }
        return b.setTags(cleanId, tags);
      }),
    openSkillMd: (input: PluginSkillOpenMdInput) =>
      wrap(() => {
        const b = backendOrThrow();
        if (typeof input === "string") {
          return b.openSkillMd(requireNonEmpty(input, "path"));
        }
        const path = requireNonEmpty(input?.path, "path");
        const title = input?.title?.trim() || input?.skillName?.trim() || undefined;
        return b.openSkillMd(path, title);
      }),
    openInIde: (canonicalPath) =>
      wrap(() => backendOrThrow().openInIde(requireNonEmpty(canonicalPath, "canonicalPath"))),
    revealFolder: (canonicalPath) =>
      wrap(() => backendOrThrow().revealFolder(requireNonEmpty(canonicalPath, "canonicalPath"))),
  };
}
