/**
 * ANNA Right-Panel Plugin SDK — UI-facing contracts (protocol v1).
 *
 * Data/wire types (manifest, envelopes, bus messages, Sidechat anchor) are shared with the
 * daemon in `packages/shared/src/plugin-protocol.ts`; this module adds the nsh TSX contracts:
 * the plugin definition + lifecycle, panel mount props and the host capability API.
 *
 * Spec: docs/PLUGIN_PROTOCOL.md
 */
import type { Accessor, CanvasRenderingContext2D, JSX } from "nsh";
import type {
  AnnaPluginCapability,
  AnnaPluginManifest,
  PluginBusMessage,
  PluginCommand,
  PluginJsonValue,
  PluginMathLayout,
  PluginProjectFile,
  PluginSidechatAction,
  PluginSidechatActionResult,
  PluginSidechatContext,
  PluginSettingsValues,
  PluginSnapshot,
  PluginWindowMode,
  PluginAgentCreateSpec,
  PluginAgentInfo,
  PluginAgentMessage,
  PluginAgentRef,
  PluginProviderCatalogSnapshot,
  PluginProviderInfo,
  PluginProviderModelInfo,
} from "../../../../../packages/shared/src/plugin-protocol";
import type {
  SkillBindingsDTO,
  SkillCatalogEntryDTO,
  SkillCatalogSnapshotDTO,
  SkillCliTarget,
  SkillDetailDTO,
  SkillGroupDTO,
  SkillImportPreviewResultDTO,
  SkillImportSourceKind,
  SkillReloadResultDTO,
  SkillScope,
  SkillUpdateCheckItemDTO,
} from "../../../../../packages/shared/src/skills";

export type {
  SkillBindingsDTO,
  SkillCatalogEntryDTO,
  SkillCatalogFilterInput,
  SkillCatalogSnapshotDTO,
  SkillCatalogSummaryDTO,
  SkillCategoryFilter,
  SkillCliSyncStateDTO,
  SkillCliTarget,
  SkillDetailDTO,
  SkillDuplicateLocationDTO,
  SkillFileEntryDTO,
  SkillGroupDTO,
  SkillHealthIssueCode,
  SkillHealthIssueDTO,
  SkillImportCandidateDTO,
  SkillImportPreviewResultDTO,
  SkillImportSourceKind,
  SkillOriginKind,
  SkillReloadResultDTO,
  SkillScope,
  SkillSecurityRiskItemDTO,
  SkillSecurityScanResultDTO,
  SkillSource,
  SkillUpdateCheckItemDTO,
} from "../../../../../packages/shared/src/skills";

export type {
  PluginWindowMode,
  PluginAgentCreateSpec,
  PluginAgentInfo,
  PluginAgentKind,
  PluginAgentMessage,
  PluginAgentMessageRole,
  PluginAgentRef,
  PluginAgentSessionInfo,
  PluginProviderCatalogSnapshot,
  PluginProviderInfo,
  PluginProviderModelInfo,
  PluginProviderSortOrder,
  AnnaPluginSettingSchema,
  PluginSettingsValues,
  AnnaPluginCapability,
  AnnaPluginEntry,
  AnnaPluginIcon,
  AnnaPluginPathIcon,
  AnnaPluginSvgIcon,
  AnnaPluginManifest,
  PluginBusMessage,
  PluginBusSource,
  PluginCommand,
  PluginJsonObject,
  PluginJsonValue,
  PluginMathLayout,
  PluginProjectFile,
  PluginSidechatAction,
  PluginSidechatActionResult,
  PluginSidechatContext,
  PluginSidechatSelectionItem,
  PluginSnapshot,
  PluginStateEnvelope,
} from "../../../../../packages/shared/src/plugin-protocol";

export type Unsubscribe = () => void;
export type AnnaPluginLocale = "zh" | "en";

/* ------------------------------------------------------------------------------------------ */
/* Theme / design tokens                                                                        */
/* ------------------------------------------------------------------------------------------ */

/**
 * Stable design tokens handed to plugins (a curated, versioned subset of the host palette:
 * plugins never see the internal `NordPalette`, so host theme refactors don't break them).
 */
export interface AnnaPluginTheme {
  mode: "dark" | "light";
  colors: {
    /** Panel / canvas background. */
    background: string;
    /** Raised surfaces (toolbars, cards) on top of `background`. */
    surface: string;
    elevated: string;
    hover: string;
    border: string;
    borderStrong: string;
    /** Faint grid / guide lines for canvases. */
    grid: string;
    text: string;
    textSecondary: string;
    textMuted: string;
    accent: string;
    accentText: string;
    accentTint: string;
    /** Foreground on top of `accent` fills. */
    accentFg: string;
    success: string;
    warning: string;
    danger: string;
  };
  fontSans: string;
  fontMono: string;
  /** User font-size offset (Settings → font size), 0..8 points. */
  fontSizeDelta: number;
  radius: { sm: number; md: number; lg: number };
}

/* ------------------------------------------------------------------------------------------ */
/* Host API                                                                                     */
/* ------------------------------------------------------------------------------------------ */

export interface AnnaPluginPanelSize {
  width: number;
  height: number;
}

export interface AnnaPluginThemeApi {
  /** Reactive tokens (read inside `<Canvas draw>` / JSX to re-render on change). */
  readonly tokens: Accessor<AnnaPluginTheme>;
  /** Font size for a base size, scaled by the user's font-size setting and pixel-snapped. */
  fontSize(base: number): number;
  /** Non-reactive listener (e.g. to rebuild caches); fires after the tokens changed. */
  onChange(listener: (theme: AnnaPluginTheme) => void): Unsubscribe;
}

export interface AnnaPluginPanelApi {
  /** Content-box size of the plugin panel (0×0 until first layout). */
  readonly size: Accessor<AnnaPluginPanelSize>;
  /** Whether the panel is currently shown in the right pane. */
  readonly visible: Accessor<boolean>;
  onResize(listener: (size: AnnaPluginPanelSize) => void): Unsubscribe;
  /** Overrides the right-pane header subtitle (`<plugin name> · <title>`); `null` clears. */
  setTitle(title: string | null): void;
}

/** Plugin-scoped persistent storage: isolated by `pluginId` + `workspaceId` (JSON values). */
export interface AnnaPluginStorageApi {
  get<T extends PluginJsonValue = PluginJsonValue>(key: string): Promise<T | null>;
  set(key: string, value: PluginJsonValue): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

export type AnnaPluginExportTarget = "file" | "clipboard";

export interface AnnaPluginExportResult {
  target: AnnaPluginExportTarget;
  /** Absolute path for `file` exports. */
  path?: string;
}

export interface AnnaPluginPngExportRequest {
  /** Logical size in points. */
  width: number;
  height: number;
  /** Pixels per point (default 2). */
  scale?: number;
  /** Draw exactly as the on-screen `<Canvas draw>` does (same context API). */
  draw: (cx: CanvasRenderingContext2D, size: AnnaPluginPanelSize) => void;
}

export interface AnnaPluginFilesApi {
  /** Root folder for this plugin+workspace's files (projects/, exports/). */
  dataDir(): Promise<string>;
  /** Shows the system open dialog filtered to the manifest's `projectFile.extension`; `null` on cancel. */
  openProject(): Promise<PluginProjectFile | null>;
  /** Wraps `data` in a project envelope and writes `<dataDir>/projects/<name>.<ext>`; returns the path. */
  saveProject(data: PluginJsonValue, options?: { name?: string; title?: string }): Promise<string>;
  /** Lists saved project files (newest first). */
  listProjects(): Promise<Array<{ name: string; path: string }>>;
  exportPng(request: AnnaPluginPngExportRequest, options: { target: AnnaPluginExportTarget; name?: string }): Promise<AnnaPluginExportResult>;
  exportSvg(svg: string, options: { target: AnnaPluginExportTarget; name?: string }): Promise<AnnaPluginExportResult>;
  exportText(text: string, options: { target: AnnaPluginExportTarget; name?: string; extension?: string }): Promise<AnnaPluginExportResult>;
  /** Reveals a path in the system file manager (`files.locate`). */
  reveal(path: string): Promise<boolean>;
  /** Previews a file in the ANNA right pane (leaves the plugin view; instance state is kept). */
  openInRightPane(path: string, options?: { title?: string }): Promise<boolean>;
}

export interface AnnaPluginBusApi {
  /** Publishes a message from this plugin instance (`source: "plugin"`). */
  publish(topic: string, payload?: PluginJsonValue): void;
  /** Subscribes to messages addressed to this instance (or broadcast); `topic` supports a trailing `*`. */
  subscribe(topic: string, handler: (message: PluginBusMessage) => void): Unsubscribe;
}

export interface AnnaPluginSidechatApi {
  /** Signals that `getSidechatContext()` output changed (bumps the anchor revision). */
  notifyContextChanged(): void;
  /** Current anchor revision. */
  readonly revision: Accessor<number>;
}

export interface AnnaPluginMathApi {
  /** `true` when the native RaTeX bridge answers (patched desktop build); `false` in the dev runtime. */
  readonly nativeAvailable: Accessor<boolean>;
  /**
   * Typesets TeX into vector paths + metrics (cached). Never rejects: resolves `null` when the
   * native bridge is unavailable or the TeX is invalid — draw `fallbackText` instead.
   */
  typeset(tex: string, options?: { display?: boolean; fontSize?: number }): Promise<PluginMathLayout | null>;
}

/** Values of the manifest's declared `settings` (edited by the user in Settings → 插件). */
export interface AnnaPluginSettingsApi {
  /** Reactive, normalized values (every declared key present; defaults filled in). */
  readonly values: Accessor<PluginSettingsValues>;
  get<T extends PluginSettingsValues[string] = PluginSettingsValues[string]>(key: string): T;
  onChange(listener: (values: PluginSettingsValues, changedKey: string) => void): Unsubscribe;
}

/**
 * Renderer for the center custom content area inside the host's unified 44px standalone window titlebar.
 * Interactive controls inside the slot receive normal press events while surrounding blank space drags the window.
 */
export type AnnaPluginTitleBarSlotRenderer = (props: AnnaPluginPanelProps) => JSX.Element;

/**
 * Host 2.0 · independent window mode (requires `window`). The SAME live instance renders its `Panel`
 * either in the right pane (`docked`) or in a desktop window (`window`, id `plugin:<pluginId>`); the
 * right pane then shows a placeholder. Closing the window docks it back. Theme, settings and
 * `panel.size` (= the window's content size below the host's 44px custom titlebar) keep flowing;
 * no state transfer is needed.
 */
export interface AnnaPluginWindowApi {
  /** Current mode (reactive). */
  readonly mode: Accessor<PluginWindowMode>;
  /** Fixed height in points (`44`) of the host-rendered standalone window custom titlebar. */
  readonly titleBarHeight: number;
  /** Whether `detach()` can work here (capability declared + desktop windows available). */
  available(): boolean;
  /** Opens the panel in its own window (focuses it when already detached). No-op when unavailable. */
  detach(): void;
  /** Closes the window and shows the panel in the right pane again. */
  dock(): void;
  toggle(): void;
  /** Brings the detached window to the front (no-op while docked). */
  focus(): void;
  /**
   * Registers (or clears with `null`) custom center content rendered inside the host's
   * unified 44px standalone window titlebar (e.g. tabs or compact tools). Returns an unsubscribe handle.
   */
  setTitleBarSlot(renderer: AnnaPluginTitleBarSlotRenderer | null): Unsubscribe;
  onChange(listener: (mode: PluginWindowMode) => void): Unsubscribe;
}

/**
 * Host 2.0 · one ISOLATED plugin conversation with an agent (`host.agents.openSession`). Keyed by
 * `(pluginId, agentId, scopeKey)` in the daemon: re-opening the same scope resumes its history; it never
 * reads/writes ANNA's main conversation. Assistant replies stream in place (`streaming: true`, same id).
 */
export interface AnnaPluginAgentSession {
  readonly id: string;
  readonly agentId: string;
  readonly scopeKey: string;
  /** `true` while a reply is being generated (reactive). */
  readonly busy: Accessor<boolean>;
  /**
   * Sends a user message. `context` is a per-turn preamble (canvas summary, action schema…; strings are
   * sent as-is, JSON is pretty-printed) that is NOT stored as message text; `refs` are the attached
   * 「引用标签」 chips (stored with the message). Resolves once the daemon accepted it (the reply streams
   * through `onMessage`).
   */
  send(text: string, opts?: { context?: PluginJsonValue; refs?: PluginAgentRef[] }): Promise<void>;
  /** Current messages, oldest first (reactive when read inside JSX / effects). */
  history(): PluginAgentMessage[];
  /** Fires for every new or changed message (each streaming delta re-fires with the grown text). */
  onMessage(listener: (message: PluginAgentMessage) => void): Unsubscribe;
  /** Stops the running reply (keeps what streamed so far). */
  abort(): Promise<void>;
  /** Re-reads history from the daemon (e.g. after a reconnect). */
  refresh(): Promise<void>;
  /** Stops listening (the conversation stays stored and can be re-opened). */
  close(): void;
}

/** Host 2.0 · agent channel (requires `agents`). */
export interface AnnaPluginAgentsApi {
  /** Capability declared and the agent channel reachable right now. */
  available(): boolean;
  /** Whether `create` is supported by this host. */
  canCreate(): boolean;
  /** Selectable agents: ANNA 总控 (isolated session), project agents, plugin assistant profiles. */
  list(): Promise<PluginAgentInfo[]>;
  /** Creates — or binds to the existing same-named — plugin assistant profile (e.g. 「数学课件助教」). */
  create?(spec: PluginAgentCreateSpec): Promise<PluginAgentInfo>;
  openSession(opts: { agentId: string; scopeKey: string; title?: string }): Promise<AnnaPluginAgentSession>;
  /**
   * Currently enabled & healthy CLI providers sorted A–Z by display name,
   * live-synced with ANNA「设置 → 服务商」. Reactive when read in JSX / `computed` / `effect`.
   */
  getEnabledProviders(): PluginProviderInfo[];
  /**
   * Visible models across enabled CLI providers (optionally filtered by `providerId`),
   * preserving provider A–Z order. Reactive when read in JSX / `computed` / `effect`.
   */
  listModels(providerId?: string): PluginProviderModelInfo[];
  /** Full provider catalog snapshot (`sortOrder: "alpha-asc"`, `enabledProviders`, `models`, `revision`). */
  getProviderCatalog(): PluginProviderCatalogSnapshot;
  /** Subscribes to real-time updates whenever「设置 → 服务商」enables/disables a CLI or updates models. */
  onProvidersChange(listener: (snapshot: PluginProviderCatalogSnapshot) => void): Unsubscribe;
}

/* ------------------------------------------------------------------------------------------ */
/* Host 2.0 · skills bridge (`skills` capability; daemon RPC `skills.*`)                      */
/* ------------------------------------------------------------------------------------------ */

export interface PluginSkillCreateInput {
  slug?: string;
  name: string;
  description: string;
  bodyMd: string;
  references?: Record<string, string>;
  scope?: SkillScope;
  bindings?: SkillBindingsDTO;
  groupId?: string | null;
  tags?: string[];
  cliTargets?: SkillCliTarget[];
}

export interface PluginSkillUpdateInput {
  skillId: string;
  name?: string;
  description?: string;
  bodyMd?: string;
  references?: Record<string, string>;
  enabled?: boolean;
  scope?: SkillScope;
  bindings?: SkillBindingsDTO;
  groupId?: string | null;
  tags?: string[];
  cliTargets?: SkillCliTarget[];
}

export interface PluginSkillImportPreviewInput {
  sourceKind: SkillImportSourceKind;
  source: string;
  ref?: string;
  subpaths?: string[];
}

export interface PluginSkillImportInput {
  sourceKind: SkillImportSourceKind;
  source: string;
  ref?: string;
  selectedSubpaths?: string[];
  scope?: SkillScope;
  bindings?: SkillBindingsDTO;
  groupId?: string | null;
  tags?: string[];
  cliTargets?: SkillCliTarget[];
  dedupeExisting?: boolean;
}

export interface PluginSkillAdoptExternalInput {
  skillId: string;
  dedupeDuplicates?: boolean;
  cliTargets?: SkillCliTarget[];
  groupId?: string | null;
  tags?: string[];
}

export interface PluginSkillGroupCreateInput {
  name: string;
  color?: string | null;
}

export interface PluginSkillGroupUpdateInput {
  groupId: string;
  name?: string;
  color?: string | null;
  sortOrder?: number;
}

export type PluginSkillOpenMdInput =
  | string
  | {
      path: string;
      /** Explicit reader tab/header title (e.g. Skill display name). */
      title?: string;
      /** Alias for `title` when passing a Skill name directly. */
      skillName?: string;
    };

/** Host 2.0 · typed skills catalog, CRUD, grouping, import, CLI sync & reader bridge (requires `skills`). */
export interface AnnaPluginSkillsApi {
  /** Capability declared and the host skills backend reachable right now. */
  available(): boolean;
  /** Reactive cached catalog snapshot (read inside JSX / `computed` / `effect`). */
  getCatalog(): SkillCatalogSnapshotDTO | null;
  /** Refreshes the full skills catalog from `annad` (respects SWR unless `force: true`). */
  refreshCatalog(options?: {
    projectId?: string;
    force?: boolean;
    staleTimeMs?: number;
  }): Promise<SkillCatalogSnapshotDTO | null>;
  /** Subscribes to live catalog updates (`skills.catalogUpdated` and mutations). */
  onCatalogChange(listener: (snapshot: SkillCatalogSnapshotDTO) => void): Unsubscribe;
  /** Fetches full on-demand details (`bodyMd`, frontmatter, files, security scan) for one skill. */
  inspect(skillId: string, projectId?: string): Promise<SkillDetailDTO>;
  /** Creates a new managed skill and syncs it to selected CLI targets. */
  create(input: PluginSkillCreateInput): Promise<{ created: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }>;
  /** Updates a skill's metadata, content, enabled state, scope, bindings, group, tags or CLI targets. */
  update(input: PluginSkillUpdateInput): Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }>;
  /** Moves a managed skill to ANNA's skills trash and removes its CLI links. */
  delete(skillId: string): Promise<{ deletedId: string; trashPath: string; catalog: SkillCatalogSnapshotDTO }>;
  /** Previews & security-scans skills from a local directory, SKILL.md, ZIP, Git URL or GitHub repo. */
  previewImport(input: PluginSkillImportPreviewInput): Promise<SkillImportPreviewResultDTO>;
  /** Imports selected skill candidates into ANNA's managed store and syncs them. */
  import(input: PluginSkillImportInput): Promise<{ imported: SkillCatalogEntryDTO[]; catalog: SkillCatalogSnapshotDTO }>;
  /** Adopts an externally discovered skill into ANNA management (optionally deduplicating copies). */
  adoptExternal(input: PluginSkillAdoptExternalInput): Promise<{
    adopted: SkillCatalogEntryDTO;
    reclaimedBytes: number;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  /** Repairs CLI junctions and removes dangling links (all skills or one `skillId`). */
  sync(skillId?: string): Promise<{
    repairedLinks: number;
    removedDangling: number;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  /** Hot-reloads skills from disk and marks active sessions for refresh. */
  reload(options?: { skillId?: string; forceRefresh?: boolean }): Promise<SkillReloadResultDTO>;
  /** Checks upstream Git commits for installed skills (all or one `skillId`). */
  checkUpdates(skillId?: string): Promise<{ checked: number; updates: SkillUpdateCheckItemDTO[] }>;
  /** Upgrades an upstream-tracked managed skill in place. */
  upgrade(skillId: string): Promise<{
    upgraded: SkillCatalogEntryDTO;
    previousSha256: string;
    catalog: SkillCatalogSnapshotDTO;
  }>;
  /** Renews or releases the daemon's filesystem watch lease for live SKILL.md hot-reload. */
  setWatchLease(active: boolean, leaseMs?: number): Promise<void>;
  /** Lists all custom skill groups persisted in SQLite. */
  listGroups(): Promise<SkillGroupDTO[]>;
  /** Creates a custom skill group. */
  createGroup(input: PluginSkillGroupCreateInput): Promise<{ group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO }>;
  /** Updates a custom skill group's name, color or sort order. */
  updateGroup(input: PluginSkillGroupUpdateInput): Promise<{ group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO }>;
  /** Deletes a custom skill group (skills in it become ungrouped). */
  deleteGroup(groupId: string): Promise<{ deletedId: string; catalog: SkillCatalogSnapshotDTO }>;
  /** Replaces the tag set on a skill. */
  setTags(skillId: string, tags: string[]): Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }>;
  /** Opens a skill's `SKILL.md` in ANNA's right-pane Markdown reader with its real Skill name. */
  openSkillMd(input: PluginSkillOpenMdInput): Promise<boolean>;
  /** Opens a skill directory in the user's preferred IDE (renewing the watch lease). */
  openInIde(canonicalPath: string): Promise<void>;
  /** Reveals a skill directory in the system file manager. */
  revealFolder(canonicalPath: string): Promise<void>;
}

export interface AnnaPluginHostApi {
  readonly protocolVersion: number;
  readonly manifest: AnnaPluginManifest;
  /** `<pluginId>@<workspaceId>` — unique per live instance. */
  readonly instanceKey: string;
  /** The ANNA workspace (project id, `"anna"` for the global workspace) this instance belongs to. */
  readonly workspaceId: string;
  readonly locale: Accessor<AnnaPluginLocale>;
  hasCapability(capability: AnnaPluginCapability): boolean;

  readonly theme: AnnaPluginThemeApi;
  readonly panel: AnnaPluginPanelApi;
  /** Requires `storage`. */
  readonly storage: AnnaPluginStorageApi;
  /** Requires `files.project` / `files.export` / `files.locate` per method. */
  readonly files: AnnaPluginFilesApi;
  /** Requires `bus`. */
  readonly bus: AnnaPluginBusApi;
  /** Requires `sidechat`. */
  readonly sidechat: AnnaPluginSidechatApi;
  /** Requires `math`. */
  readonly math: AnnaPluginMathApi;
  /** Declared settings values (no capability needed; empty when the manifest declares none). */
  readonly settings: AnnaPluginSettingsApi;
  /** Host 2.0 · requires `window` (`mode`/`available`/`onChange` work without it). */
  readonly window: AnnaPluginWindowApi;
  /** Host 2.0 · requires `agents`. */
  readonly agents: AnnaPluginAgentsApi;
  /** Host 2.0 · requires `skills`. */
  readonly skills: AnnaPluginSkillsApi;

  /** Debounced persistence of `serialize()` into storage (`storage` capability). */
  requestPersist(): void;
  /** Short host toast-less status log (dev diagnostics; kept in the instance's ring buffer). */
  log(level: "info" | "warn" | "error", message: string): void;
}

/* ------------------------------------------------------------------------------------------ */
/* Plugin definition & lifecycle                                                               */
/* ------------------------------------------------------------------------------------------ */

/** Props the host passes to the plugin's panel component (one mount per right-pane show). */
export interface AnnaPluginPanelProps {
  host: AnnaPluginHostApi;
  /** Panel content size (same as `host.panel.size`). */
  size: Accessor<AnnaPluginPanelSize>;
  /** Reactive theme tokens (same as `host.theme.tokens`). */
  theme: Accessor<AnnaPluginTheme>;
}

/**
 * A live plugin instance: one per (plugin, workspace), created by `mount` and kept alive while
 * the user switches right-pane views (the panel component may mount/unmount many times).
 */
export interface AnnaPluginInstance<S extends PluginJsonValue = PluginJsonValue> {
  /** The right-pane UI. Must fill its parent (`flex: 1`); size comes from `props.size`. */
  Panel: (props: AnnaPluginPanelProps) => JSX.Element;
  /**
   * Optional center content rendered inside the host's unified 44px standalone window titlebar
   * (e.g. tabs, compact tools). Legacy plugins omitting this simply leave the center area draggable.
   */
  TitleBarSlot?: AnnaPluginTitleBarSlotRenderer;
  /** Snapshot of the persistent state (JSON). Called on persist, project save and unmount. */
  serialize?(): S;
  /** Restores a state produced by `serialize` (possibly an older `schemaVersion`). */
  restore?(state: S, info: { schemaVersion: number; source: "storage" | "project" }): void;
  /** Releases timers / subscriptions. The host already drops bus subscriptions it handed out. */
  unmount?(): void;
  /** Isolated Sidechat anchor: current selection + summary (+ optional SVG / PNG). */
  getSidechatContext?(): Omit<PluginSidechatContext, "pluginId" | "pluginVersion" | "instanceKey" | "workspaceId" | "revision" | "capturedAt"> | Promise<Omit<PluginSidechatContext, "pluginId" | "pluginVersion" | "instanceKey" | "workspaceId" | "revision" | "capturedAt">>;
  /** Applies a Sidechat-proposed structured edit. */
  applySidechatAction?(action: PluginSidechatAction): PluginSidechatActionResult | Promise<PluginSidechatActionResult>;
  /** Handles `plugin.command` bus requests (Agent / Daemon). */
  onCommand?(command: PluginCommand): PluginJsonValue | undefined | Promise<PluginJsonValue | undefined>;
  /** Answers `plugin.snapshot.request`. */
  getSnapshot?(): Omit<PluginSnapshot, "capturedAt"> | Promise<Omit<PluginSnapshot, "capturedAt">>;
}

export interface AnnaPlugin<S extends PluginJsonValue = PluginJsonValue> {
  manifest: AnnaPluginManifest;
  /** Version of the `serialize()` shape (default 1); stored in envelopes and handed to `restore`. */
  stateSchemaVersion?: number;
  /** Creates an instance. Runs outside any component: create signals here, not effects that need a view. */
  mount(host: AnnaPluginHostApi): AnnaPluginInstance<S>;
}

/** Identity helper giving plugin authors full inference. */
export function definePlugin<S extends PluginJsonValue>(plugin: AnnaPlugin<S>): AnnaPlugin<S> {
  return plugin;
}

/** Error thrown/rejected by host APIs. */
export type PluginHostErrorCode =
  | "ERR_CAPABILITY"
  | "ERR_UNAVAILABLE"
  | "ERR_INVALID"
  | "ERR_IO"
  | "ERR_TIMEOUT"
  | "ERR_NO_HANDLER";

export class PluginHostError extends Error {
  readonly code: PluginHostErrorCode;
  constructor(code: PluginHostErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "PluginHostError";
  }
}
