/**
 * App-side skills bridge for ANNA Host 2.0 plugins (`host.skills`).
 *
 * Reuses the main window's single `annad` WebSocket JSON-RPC connection and reactive
 * `skillsCatalog` signal — never opens a second daemon socket, and keeps plugin views
 * live-synced with `skills.catalogUpdated` events and mutations.
 */
import type {
  SkillCatalogEntryDTO,
  SkillCatalogSnapshotDTO,
  SkillDetailDTO,
  SkillGroupDTO,
  SkillImportPreviewResultDTO,
  SkillReloadResultDTO,
  SkillUpdateCheckItemDTO,
} from "../../../../packages/shared/src/skills";
import type { PluginSkillsBackend } from "../plugins/host/skills";
import type {
  PluginSkillAdoptExternalInput,
  PluginSkillCreateInput,
  PluginSkillGroupCreateInput,
  PluginSkillGroupUpdateInput,
  PluginSkillImportInput,
  PluginSkillImportPreviewInput,
  PluginSkillUpdateInput,
} from "../plugins/sdk/types";

export interface PluginSkillsBridge extends PluginSkillsBackend {
  /** Broadcasts an updated catalog snapshot to every subscribed plugin listener. */
  notifyCatalogChanged(snapshot: SkillCatalogSnapshotDTO): void;
}

export interface StorePluginSkillsBridgeDeps {
  available: () => boolean;
  getCatalog: () => SkillCatalogSnapshotDTO | null;
  refreshCatalog: (options?: {
    projectId?: string;
    force?: boolean;
    staleTimeMs?: number;
  }) => Promise<SkillCatalogSnapshotDTO | null>;
  inspect: (skillId: string, projectId?: string) => Promise<SkillDetailDTO>;
  create: (
    input: PluginSkillCreateInput,
  ) => Promise<{ created: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }>;
  update: (
    input: PluginSkillUpdateInput,
  ) => Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }>;
  delete: (skillId: string) => Promise<{
    deletedId: string;
    trashPath: string;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  previewImport: (input: PluginSkillImportPreviewInput) => Promise<SkillImportPreviewResultDTO>;
  import: (
    input: PluginSkillImportInput,
  ) => Promise<{ imported: SkillCatalogEntryDTO[]; catalog: SkillCatalogSnapshotDTO }>;
  adoptExternal: (input: PluginSkillAdoptExternalInput) => Promise<{
    adopted: SkillCatalogEntryDTO;
    reclaimedBytes: number;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  sync: (skillId?: string) => Promise<{
    repairedLinks: number;
    removedDangling: number;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  reload: (options?: { skillId?: string; forceRefresh?: boolean }) => Promise<SkillReloadResultDTO>;
  checkUpdates: (skillId?: string) => Promise<{ checked: number; updates: SkillUpdateCheckItemDTO[] }>;
  upgrade: (skillId: string) => Promise<{
    upgraded: SkillCatalogEntryDTO;
    previousSha256: string;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  setWatchLease: (active: boolean, leaseMs?: number) => Promise<void>;
  listGroups: () => Promise<SkillGroupDTO[]>;
  createGroup: (
    input: PluginSkillGroupCreateInput,
  ) => Promise<{ group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO }>;
  updateGroup: (
    input: PluginSkillGroupUpdateInput,
  ) => Promise<{ group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO }>;
  deleteGroup: (
    groupId: string,
  ) => Promise<{ deletedId: string; catalog: SkillCatalogSnapshotDTO }>;
  setTags: (
    skillId: string,
    tags: string[],
  ) => Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }>;
  openSkillMd: (path: string, title?: string) => Promise<boolean>;
  openInIde: (canonicalPath: string) => Promise<void>;
  revealFolder: (canonicalPath: string) => Promise<void>;
}

/** Creates the app-side skills bridge backed by `AnnaStore`'s single daemon RPC channel. */
export function createStorePluginSkillsBridge(deps: StorePluginSkillsBridgeDeps): PluginSkillsBridge {
  const listeners = new Set<(snapshot: SkillCatalogSnapshotDTO) => void>();

  return {
    available: deps.available,
    getCatalog: deps.getCatalog,
    refreshCatalog: deps.refreshCatalog,
    subscribeCatalog(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    inspect: deps.inspect,
    create: deps.create,
    update: deps.update,
    delete: deps.delete,
    previewImport: deps.previewImport,
    import: deps.import,
    adoptExternal: deps.adoptExternal,
    sync: deps.sync,
    reload: deps.reload,
    checkUpdates: deps.checkUpdates,
    upgrade: deps.upgrade,
    setWatchLease: deps.setWatchLease,
    listGroups: deps.listGroups,
    createGroup: deps.createGroup,
    updateGroup: deps.updateGroup,
    deleteGroup: deps.deleteGroup,
    setTags: deps.setTags,
    openSkillMd: deps.openSkillMd,
    openInIde: deps.openInIde,
    revealFolder: deps.revealFolder,
    notifyCatalogChanged(snapshot) {
      for (const listener of [...listeners]) {
        try {
          listener(snapshot);
        } catch (err) {
          console.warn("[plugin-skills] catalog listener threw", err);
        }
      }
    },
  };
}
