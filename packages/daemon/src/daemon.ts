import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { arch as hostOsArch, platform as hostOsPlatform, release as hostOsRelease } from "node:os";
import { join, resolve } from "node:path";
import type {
  AnnaFeatureFlags,
  CliDriverId,
  DaemonDiscoveryInfo,
  DaemonWorkerBriefDTO,
  SubAgentDTO,
  SystemHotRestartResult,
  SystemResumeInterruptedWorkersResult,
  SystemShutdownAllResult,
  SystemStatusResult,
} from "@anna/shared";
import {
  ANNA_DAEMON_VERSION,
  AnnaRpcError,
  buildMemoryNodeUri,
  clampSidechatContext,
  extractMemoryNodeSlug,
  getSerializableRbacMatrix,
  isCliDriverId,
  isCliProviderDisabled,
  JSON_RPC_ERRORS,
  MEMORY_L0_MAX_ITEMS,
  resolveAnnaFeatureFlags,
  resolveEffectiveProjectRoles,
} from "@anna/shared";
import {
  ensureAnnaDirectories,
  isAutomatedTestRuntime,
  isSameAnnaHomePath,
  resolveAnnaPaths,
  resolveDefaultHostAnnaHome,
  writeEndpointCmdScript,
  type AnnaPaths,
} from "./config/paths.ts";
import { inspectActiveForeignInstanceLock } from "./lifecycle/instance-lock.ts";
import { validateProjectLogoPath } from "./config/logo-detector.ts";
import { isProjectGitReady } from "./worktree/manager.ts";
import { EventJournal } from "./db/event-journal.ts";
import { createRepositories, type Repositories } from "./db/repos/index.ts";
import { AnnaSqlite } from "./db/sqlite.ts";
import { CliSupplyRegistry, onAntigravityTierChanged } from "./cli-supply/registry.ts";
import { CliAccountService } from "./cli-supply/cli-account-service.ts";
import {
  CliUpdateService,
  type CliUpdateServiceOptions,
} from "./cli-supply/cli-update-service.ts";
import {
  CliInstallService,
  autoBindInitialDefaultsFromSupply,
  type CliInstallServiceOptions,
} from "./cli-supply/cli-install-service.ts";
import { SkillsService } from "./cli-supply/skills-service.ts";
import { BookmarkService } from "./orchestrator/bookmark-service.ts";
import { DeliverableService } from "./orchestrator/deliverable-service.ts";
import { TaskCardService } from "./orchestrator/task-card-service.ts";
import { buildReleaseAgentPrompt, ReleaseService } from "./orchestrator/release-service.ts";
import { ScratchpadService } from "./orchestrator/scratchpad-service.ts";
import { JoinCoordinator } from "./orchestrator/join-coordinator.ts";
import { MemoryV2Service } from "./orchestrator/memory-v2-service.ts";
import { ModelCooldownLedger } from "./orchestrator/model-cooldown-ledger.ts";
import { setDefaultOrchV2ProbeLogsDir } from "./diagnostics/orch-v2-probe.ts";
import { ThemeService } from "./orchestrator/theme-service.ts";
import { WebLinkTitleService } from "./orchestrator/web-link-title-service.ts";
import { shouldSlimHelloSnapshot, slimWorkspaceSnapshotForMobile } from "./remote/mobile-snapshot.ts";
import { CliUsageService } from "./cli-supply/usage-service.ts";
import { FastshManager, type FastshManagerOptions } from "./fastshManager.ts";
import { CargoCacheManager, type CargoCacheManagerOptions } from "./cargoCacheManager.ts";
import {
  CustomToolsService,
  type CustomToolsServiceOptions,
} from "./tools/custom-tools-service.ts";
import { assertCliProviderEnabled, DriverFactory } from "./harness/driver-factory.ts";
import { validateModelInCatalog, type ModelCatalogChoiceEntry } from "./harness/model-selection.ts";
import { PtyHub } from "./harness/pty-hub.ts";
import { ProcessTreeRegistry } from "./harness/win32-job.ts";
import { McpGateway } from "./mcp/mcp-gateway.ts";
import { ExternalMcpService } from "./mcp/external-mcp-service.ts";
import { AgentTraceService } from "./orchestrator/agent-trace-service.ts";
import { AnnaService, stripSnapshotMessageTrace } from "./orchestrator/anna-service.ts";
import { ArenaService } from "./orchestrator/arena-service.ts";
import { CollabBusService } from "./orchestrator/collab-bus.service.ts";
import { CircuitBreaker } from "./orchestrator/circuit-breaker.ts";
import { CommandBus } from "./orchestrator/command-bus.ts";
import { DecisionGate } from "./orchestrator/decision-gate.ts";
import { HookService } from "./orchestrator/hook-service.ts";
import { hydrateMessageAttachments } from "./orchestrator/attachment-helpers.ts";
import {
  AttachmentTransferService,
  resolveUploadTransportFromPrincipal,
} from "./orchestrator/attachment-transfer.ts";
import { LifecycleService } from "./orchestrator/lifecycle-service.ts";
import { PluginAgentService } from "./orchestrator/plugin-agent-service.ts";
import { SideThreadService } from "./orchestrator/side-thread-service.ts";
import { PluginPackageService } from "./orchestrator/plugin-package-service.ts";
import { PlanService } from "./orchestrator/plan-service.ts";
import {
  NetworkRecoveryManager,
  type NetworkRecoveryOptions,
} from "./orchestrator/network-recovery.ts";
import { ProjectService } from "./orchestrator/project-service.ts";
import { SchedulerService } from "./orchestrator/scheduler.ts";
import { StallDetector } from "./orchestrator/stall-detector.ts";
import {
  StartupRecoveryCoordinator,
  type StartupRecoveryOptions,
  type StartupRecoveryReport,
} from "./orchestrator/startup-recovery.ts";
import {
  UpdateService,
  type UpdateFetchFn,
  type UpgradeSpawnExecutor,
} from "./orchestrator/update-service.ts";
import { settleRunningChecklistOnWorkerExit } from "./orchestrator/task-checklist.ts";
import { conversationKeyFor, parseConversationKey } from "./orchestrator/chat-queue.ts";
import { FrameCoalescer } from "./server/frame-coalescer.ts";
import { HttpWsGateway, type HttpWsGatewayDeps } from "./server/http-ws.ts";
import { removeDiscoveryFileIfOwned, writeDiscoveryFileAtomic } from "./lifecycle/discovery-file.ts";
import type { MobileApkResolverOptions } from "./server/mobile-apk.ts";
import { RpcRouter, type RpcHandlerTable } from "./server/rpc-router.ts";
import {
  buildLocalRemoteBriefingPayload,
  PresenceRouter,
  RelayBridge,
  REMOTE_BRIEFING_FETCH_STATUSES,
  RemoteConfigStore,
  RemotePeerManager,
  RemoteService,
} from "./remote/index.ts";
import { DiffService } from "./worktree/diff-service.ts";
import { LocalFsService } from "./worktree/fs-service.ts";
import { GcReaper } from "./worktree/gc-reaper.ts";
import { launchWorktreeInIde } from "./worktree/ide-launcher.ts";
import { MergePipeline } from "./worktree/merge-pipeline.ts";
import {
  readClipboardImageToPng,
  type ClipboardImageReadResult,
} from "./utils/clipboard-image.ts";
import { trimDaemonMemory } from "./utils/win32-memory.ts";
import {
  assertSafeGlobalMemoryContent,
  scanGlobalMemoryContent,
} from "./db/memory-security.ts";
import { inspectProjectAnnaYaml } from "./worktree/anna-yaml.ts";
import { GitForgeService } from "./worktree/git-forge.service.ts";
import { resolveLiveSkillGuide } from "./cli/anna-cli.ts";
import { isValidExternalSessionId, scanExternalCliSessions } from "./cli-supply/session-importer.ts";
import { probeCustomEndpoint } from "./cli-supply/endpoint-probe.ts";
import { TerminalAgentHooksRegistry } from "./harness/terminal-agent-hooks.ts";
import { runDeliverablePrecheck } from "./orchestrator/deliverable-precheck.ts";
import { DiagnosticsService, EventLoopLagRing } from "./diagnostics/diagnostics.service.ts";
import { PluginV2Runtime } from "./plugins/plugin-v2-runtime.ts";
import { SubdomainProxyRegistry } from "./server/subdomain-proxy.ts";
import { PortInspectorService, type PortScannerAdapter } from "./server/port-inspector.ts";
import {
  VisualReviewService,
  type VisualReviewServiceOptions,
} from "./server/visual-review-service.ts";
import {
  listUnifiedAgentProfileViews,
  resolveUnifiedRoleOrProfile,
} from "./orchestrator/unified-role.ts";
import { roleProfileToAgentProfileDTO } from "@anna/shared";

export interface AnnaDaemonOptions {
  /** Required explicit ANNA_HOME directory (never implicitly falls back to host ~/.anna). */
  annaHome: string;
  host?: string;
  port?: number;
  authToken?: string;
  version?: string;
  writeDiscoveryFile?: boolean;
  startBackgroundTimers?: boolean;
  buildMetaPath?: string | null;
  prebuiltDir?: string | null;
  spawnUpgrade?: UpgradeSpawnExecutor;
  updateFetch?: UpdateFetchFn;
  networkRecoveryOptions?: NetworkRecoveryOptions;
  startupRecoveryOptions?: StartupRecoveryOptions;
  readClipboardImage?: () => Promise<ClipboardImageReadResult>;
  /** Optional override for waiting-Worker idle TTL auto-archive (ms). */
  workerIdleTtlMs?: number;
  /** Optional override for /m mobile static web bundle directory. */
  mobileDistDir?: string | null;
  /** Optional override for /api/mobile/* APK update lookup paths. */
  mobileApkOptions?: MobileApkResolverOptions | null;
  /** Optional explicit portable/runtime `dist/mobile` directory for mobile APK & OTA auto-sync. */
  mobileApkDir?: string | null;
  /** Optional override for remote pairing code TTL (ms). */
  remotePairingTtlMs?: number;
  /** Optional clock override for remote pairing/auth tests. */
  remoteNow?: () => number;
  /** Optional override for RemotePeerManager background heartbeat interval (ms). */
  remotePeerHeartbeatIntervalMs?: number;
  /** Optional override for RemotePeerManager single probe timeout (ms, clamped <= 3000). */
  remotePeerProbeTimeoutMs?: number;
  /** Optional request IP resolver override for non-localhost auth tests. */
  resolveRequestIp?: HttpWsGatewayDeps["resolveRequestIp"];
  /** Optional overrides for FastshManager (platform, fetch, exec, env in tests). */
  fastshOptions?: Omit<FastshManagerOptions, "paths">;
  /** Optional overrides for CargoCacheManager (platform, arch, fetch, exec, extractor in tests). */
  cargoCacheOptions?: Omit<CargoCacheManagerOptions, "paths" | "settingsRepo">;
  /** Optional overrides for CustomToolsService (toolsDir, execCommand, timeouts in tests). */
  customToolsOptions?: Omit<CustomToolsServiceOptions, "toolsDir"> & { toolsDir?: string };
  cliUpdateOptions?: Partial<
    Pick<
      CliUpdateServiceOptions,
      | "fetchLatestVersion"
      | "runUpdateCommand"
      | "fetchTimeoutMs"
      | "cacheTtlMs"
      | "updateTimeoutMs"
      | "idlePollIntervalMs"
      | "now"
    >
  >;
  /**
   * Optional lifecycle hook invoked immediately after the HTTP/WS gateway starts listening and BEFORE
   * `daemon.json` is published, allowing `index.ts` to transition `annad.lock` to `"running"` atomically first.
   */
  onListening?: (info: DaemonDiscoveryInfo) => void;
  /**
   * Optional lifecycle hook invoked ~60ms after `system.hotRestart` flushes its RPC acknowledgement.
   * Production (`index.ts`) stops this daemon, releases `daemon.json` + `annad.lock`, launches a detached
   * successor `annad`, and exits; unit tests can override to coordinate deterministic in-process restarts.
   */
  onHotRestart?: () => Promise<void> | void;
  /** Optional lifecycle hook invoked ~40ms after `system.shutdownAll` flushes its RPC acknowledgement. */
  onShutdownAll?: () => Promise<void> | void;
  /** Override fixed-port EADDRINUSE retry count for deterministic tests (default 12). */
  portRetryAttempts?: number;
  /** Override fixed-port EADDRINUSE retry delay in ms for deterministic tests (default 200). */
  portRetryDelayMs?: number;
  /** Optional injectable port scanner adapter for deterministic O-P0-3 port attribution tests. */
  portScanner?: PortScannerAdapter;
  /** Optional overrides for CliInstallService (e.g. deterministic mock runner in tests). */
  cliInstallOptions?: Partial<CliInstallServiceOptions>;
  /** Optional overrides for VisualReviewService (e.g. injectable browser launcher in tests). */
  visualReviewOptions?: VisualReviewServiceOptions;
  /** Optional explicit V2 feature flag overrides (defaults depend on local vs ANNA_PUBLIC_RELEASE=1). */
  featureFlags?: Partial<AnnaFeatureFlags>;
  /** Optional injectable PID liveness check for deterministic `annad.lock` guard tests. */
  isLockPidAlive?: (pid: number) => boolean;
  /** Optional injectable clock for deterministic `annad.lock` guard tests. */
  lockNow?: () => number;
}

/**
 * Longest `system.hello` waits on the cold-boot CLI account probe before answering anyway.
 * Set to 0ms so `system.hello` never blocks first paint on CLI subprocesses; probe results
 * stream asynchronously via `cli.accountUpdated`.
 */
export const HELLO_ACCOUNT_PROBE_BUDGET_MS = 0;

/** Resolves when `p` settles or after `ms`, whichever is first (never rejects). */
export async function waitAtMost(p: Promise<unknown>, ms: number): Promise<"settled" | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      p.then(
        () => "settled" as const,
        () => "settled" as const,
      ),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), Math.max(0, ms));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class AnnaDaemon {
  public readonly paths: AnnaPaths;
  public readonly version: string;
  public readonly featureFlags: AnnaFeatureFlags;
  public readonly authToken: string;
  public readonly startedAt: number;
  private disposeTierListener: (() => void) | null = null;
  private disposeTraceTurnEnded: (() => void) | null = null;
  private disposeCommandBusTurnCleared: (() => void) | null = null;
  private disposeWaveJournalBridge: (() => void) | null = null;
  /** Unique per daemon boot; lets reconnecting clients detect a restart (→ full snapshot). */
  public readonly instanceId: string = randomBytes(8).toString("hex");
  public readonly sqlite: AnnaSqlite;
  public readonly repos: Repositories;
  public readonly journal: EventJournal;
  /** Live agent execution trace (chat.trace / chat.activity broadcasts + agent_traces audit trail). */
  public readonly traceService: AgentTraceService;
  public readonly cliRegistry: CliSupplyRegistry;
  public readonly cliAccountService: CliAccountService;
  public readonly cliUsageService: CliUsageService;
  public readonly cliUpdateService: CliUpdateService;
  public readonly cliInstallService: CliInstallService;
  public readonly skillsService: SkillsService;
  public readonly bookmarkService: BookmarkService;
  public readonly deliverableService: DeliverableService;
  public readonly taskCardService: TaskCardService;
  public readonly releaseService: ReleaseService;
  public readonly scratchpadService: ScratchpadService;
  public readonly joinCoordinator: JoinCoordinator;
  public readonly modelCooldownLedger: ModelCooldownLedger;
  public readonly memoryV2Service: MemoryV2Service;
  /** External user-editable color token JSON themes (`~/.anna/themes/*.json`) + live watcher. */
  public readonly themeService: ThemeService;
  public readonly driverFactory: DriverFactory;
  public readonly processRegistry: ProcessTreeRegistry;
  public readonly ptyHub: PtyHub;
  public readonly mcpGateway: McpGateway;
  public readonly externalMcpService: ExternalMcpService;
  public readonly coalescer: FrameCoalescer;
  public readonly decisionGate: DecisionGate;
  public readonly breaker: CircuitBreaker;
  public readonly stallDetector: StallDetector;
  public readonly networkRecovery: NetworkRecoveryManager;
  public readonly startupRecovery: StartupRecoveryCoordinator;
  public readonly diffService: DiffService;
  public readonly fsService: LocalFsService;
  public readonly webLinkTitleService: WebLinkTitleService;
  public readonly hookService: HookService;
  public readonly updateService: UpdateService;
  public readonly schedulerService: SchedulerService;
  public readonly gcReaper: GcReaper;
  public readonly mergePipeline: MergePipeline;
  public readonly planService: PlanService;
  public readonly projectService: ProjectService;
  public readonly lifecycleService: LifecycleService;
  public readonly arenaService: ArenaService;
  /** Right-pane plugin agent channel: isolated plugin-scoped conversations (`plugin.agent.*`). */
  public readonly pluginAgentService: PluginAgentService;
  /** Ephemeral `/side` floating drawer pure-chat engine (`sideThread.*`, purely in-memory). */
  public readonly sideThreadService: SideThreadService;
  /** `.annaplugin` package management (`~/.anna/plugins/<id>/`) & Windows file association. */
  public readonly pluginPackageService: PluginPackageService;
  public readonly annaService: AnnaService;
  public readonly commandBus: CommandBus;
  public readonly fastshManager: FastshManager;
  public readonly cargoCacheManager: CargoCacheManager;
  public readonly customToolsService: CustomToolsService;
  public readonly remoteStore: RemoteConfigStore;
  public readonly remoteService: RemoteService;
  public readonly relayBridge: RelayBridge;
  public readonly remotePeerManager: RemotePeerManager;
  public readonly collabBus: CollabBusService;
  public readonly presenceRouter: PresenceRouter;
  public readonly gitForge: GitForgeService;
  public readonly terminalAgentHooks: TerminalAgentHooksRegistry;
  public readonly eventLoopLagRing: EventLoopLagRing;
  public readonly diagnosticsService: DiagnosticsService;
  public readonly pluginV2Runtime: PluginV2Runtime;
  public readonly proxyRegistry: SubdomainProxyRegistry;
  public readonly portInspector: PortInspectorService;
  /** Independent Visual Pin Annotator local preview proxy & submission engine (`visualReview.*`). */
  public readonly visualReviewService: VisualReviewService;
  public readonly rpcRouter: RpcRouter;
  public readonly gateway: HttpWsGateway;

  private readonly writeDiscoveryFile: boolean;
  private readonly startBackgroundTimers: boolean;
  private readonly customReadClipboardImage?: () => Promise<ClipboardImageReadResult>;
  public readonly attachmentTransfer: AttachmentTransferService;
  private readonly onListeningHook?: (info: DaemonDiscoveryInfo) => void;
  private readonly onHotRestartHook?: () => Promise<void> | void;
  private readonly onShutdownAllHook?: () => Promise<void> | void;
  private started = false;
  private hotRestartInFlight = false;
  private shutdownAllInFlight = false;
  private bootTrimTimer: ReturnType<typeof setTimeout> | null = null;
  private bootBackfillTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTrimTimer: ReturnType<typeof setTimeout> | null = null;
  private releaseArchiveTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: AnnaDaemonOptions) {
    const explicitAnnaHome =
      typeof options?.annaHome === "string" ? options.annaHome.trim() : "";
    if (!explicitAnnaHome) {
      throw new Error(
        "[AnnaDaemon] Refusing to instantiate without an explicit non-empty `options.annaHome` (implicit fallback to host production ANNA_HOME is forbidden).",
      );
    }
    const resolvedPaths = resolveAnnaPaths(explicitAnnaHome);
    if (
      isAutomatedTestRuntime() &&
      isSameAnnaHomePath(resolvedPaths.annaHome, resolveDefaultHostAnnaHome())
    ) {
      throw new Error(
        `[AnnaDaemon] Refusing to open host production ANNA_HOME "${resolvedPaths.annaHome}" inside an automated test runtime. Pass an isolated temp directory in options.annaHome.`,
      );
    }
    const foreignLockHolder = inspectActiveForeignInstanceLock({
      lockPath: resolvedPaths.instanceLockPath,
      isPidAlive: options.isLockPidAlive,
      now: options.lockNow,
    });
    if (foreignLockHolder) {
      throw new Error(
        `[AnnaDaemon] Refusing to instantiate against locked ANNA_HOME "${resolvedPaths.annaHome}": "${resolvedPaths.instanceLockPath}" is actively held by live pid=${foreignLockHolder.pid} (state=${foreignLockHolder.state}).`,
      );
    }
    this.paths = resolvedPaths;
    ensureAnnaDirectories(this.paths);
    this.version = options?.version ?? ANNA_DAEMON_VERSION;
    this.authToken = options?.authToken ?? randomBytes(32).toString("hex");
    this.startedAt = Date.now();
    this.writeDiscoveryFile = options?.writeDiscoveryFile ?? true;
    this.startBackgroundTimers = options?.startBackgroundTimers ?? true;
    this.customReadClipboardImage = options?.readClipboardImage;
    this.attachmentTransfer = new AttachmentTransferService(this.paths.uploadsDir, () =>
      this.gateway ? { httpUrl: this.gateway.httpUrl, authToken: this.authToken } : undefined,
    );
    this.onListeningHook = options?.onListening;
    this.onHotRestartHook = options?.onHotRestart;
    this.onShutdownAllHook = options?.onShutdownAll;

    this.sqlite = new AnnaSqlite(this.paths.dbPath);
    let buildMetaPublic = false;
    try {
      const metaCandidates: string[] = [];
      const addMetaCandidate = (p: string | null | undefined) => {
        const clean = p?.trim();
        if (clean && !metaCandidates.includes(clean)) metaCandidates.push(clean);
      };
      addMetaCandidate(options?.buildMetaPath);
      addMetaCandidate(process.env.ANNA_BUILD_META);
      addMetaCandidate(process.env.ANNA_BUILD_META_PATH);
      if (process.argv[1]) {
        const scriptDir = resolve(process.argv[1], "..");
        addMetaCandidate(join(scriptDir, "build-meta.json"));
        addMetaCandidate(resolve(scriptDir, "..", "build-meta.json"));
      }
      const execDir = resolve(process.execPath, "..");
      addMetaCandidate(join(execDir, "build-meta.json"));
      addMetaCandidate(resolve(execDir, "..", "build-meta.json"));

      for (const candidateMetaPath of metaCandidates) {
        if (!existsSync(candidateMetaPath)) continue;
        const parsedMeta = JSON.parse(readFileSync(candidateMetaPath, "utf8")) as {
          releaseChannel?: unknown;
        };
        if (parsedMeta?.releaseChannel === "public" || parsedMeta?.releaseChannel === "local") {
          buildMetaPublic = parsedMeta.releaseChannel === "public";
          break;
        }
      }
    } catch {
      buildMetaPublic = false;
    }
    this.featureFlags = resolveAnnaFeatureFlags({
      env: process.env,
      buildMetaPublic,
      overrides: options?.featureFlags,
    });
    setDefaultOrchV2ProbeLogsDir(this.paths.logsDir);
    const crashSnapshot = this.sqlite.reconcileCrashOrphans();
    this.repos = createRepositories(this.sqlite);
    this.joinCoordinator = new JoinCoordinator(this.sqlite);
    this.modelCooldownLedger = new ModelCooldownLedger();
    this.memoryV2Service = new MemoryV2Service(this.repos.memoryV2, this.repos, {
      probeEnabled: this.featureFlags.v2Probe,
    });
    if (this.featureFlags.v2Memory) {
      this.memoryV2Service.migrateLegacyGlobalMemoryAndBookmarks();
    }
    this.repos.messages.setUploadsDir(this.paths.uploadsDir);
    this.mcpGateway = new McpGateway({ featureFlags: this.featureFlags });
    this.journal = new EventJournal(this.sqlite);
    this.traceService = new AgentTraceService(this.journal, this.repos.agentTraces);
    this.cliRegistry = new CliSupplyRegistry(this.paths.runtimeDir);
    this.cliAccountService = new CliAccountService(this.repos, this.cliRegistry);
    // Every stored-account change (boot probe, login, logout, switch) reaches connected clients live.
    this.cliAccountService.setOnAccountsChanged((driver, accounts) => {
      this.journal.append({ type: "cli.accountUpdated", payload: { driver, accounts } });
    });
    // P0 #4b: Switching / re-logging CLI account clears that driver's stale 429 cooldown entries immediately.
    this.cliAccountService.setOnAuthSessionChanged((driver) => {
      const cleared = this.modelCooldownLedger.clear(driver);
      if (cleared > 0) {
        this.broadcastModelCooldowns();
      }
    });

    this.processRegistry = new ProcessTreeRegistry();
    this.skillsService = new SkillsService(this.repos, {
      skillsDir: this.paths.skillsDir,
      annaHome: this.paths.annaHome,
      journal: this.journal,
      processRegistry: this.processRegistry,
      onCatalogHashChanged: async (hash, opts) => {
        if (!this.commandBus) return { reloadedScopeKeys: [], markedRunningScopeKeys: [] };
        return await this.commandBus.reconcileSkillsCatalogHash(hash, opts);
      },
    });
    this.bookmarkService = new BookmarkService({
      bookmarks: this.repos.bookmarks,
      journal: this.journal,
      memoryV2: this.featureFlags.v2Memory ? this.memoryV2Service : undefined,
    });
    this.deliverableService = new DeliverableService({
      deliverables: this.repos.deliverables,
      projects: this.repos.projects,
      subAgents: this.repos.subAgents,
      journal: this.journal,
    });
    this.taskCardService = new TaskCardService({
      repos: this.repos,
      journal: this.journal,
    });
    this.releaseService = new ReleaseService({
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
      processRegistry: this.processRegistry,
      annaHome: this.paths.annaHome,
      onReleaseCompleted: () => {
        void this.updateService.checkStatus(true).catch(() => {});
      },
      onProjectUpdated: (projRec) => this.projectService.toProjectSummary(projRec),
      probeEnabled: this.featureFlags.v2Probe,
    });
    this.scratchpadService = new ScratchpadService({
      journal: this.journal,
      scratchpadsDir: this.paths.scratchpadsDir,
    });
    this.themeService = new ThemeService({
      themesDir: this.paths.themesDir,
      journal: this.journal,
    });
    this.fastshManager = new FastshManager({
      paths: this.paths,
      ...options?.fastshOptions,
    });
    this.cargoCacheManager = new CargoCacheManager({
      paths: this.paths,
      settingsRepo: this.repos.settings,
      ...options?.cargoCacheOptions,
    });
    this.customToolsService = new CustomToolsService({
      ...options?.customToolsOptions,
      toolsDir: options?.customToolsOptions?.toolsDir ?? this.paths.toolsDir,
    });
    this.externalMcpService = new ExternalMcpService(this.repos.externalMcpServers, this.journal);
    this.driverFactory = new DriverFactory(this.cliRegistry, {
      isCliDisabled: (cli) =>
        isCliProviderDisabled(cli, this.repos.settings.getFullSettings().providerConfigs),
    });
    this.cliUsageService = new CliUsageService({
      cliRegistry: this.cliRegistry,
      settingsRepo: this.repos.settings,
      processRegistry: this.processRegistry,
    });
    this.ptyHub = new PtyHub(this.sqlite, this.repos, this.journal, this.processRegistry);
    this.ptyHub.setHuacnleeCargoEnvProvider(() => this.cargoCacheManager.getActiveEnvConfigSync());
    this.ptyHub.setCustomToolsEnvProvider(() => this.customToolsService.getInjectedEnv());
    this.coalescer = new FrameCoalescer(this.journal, 33);
    this.decisionGate = new DecisionGate(this.sqlite, this.repos, this.journal);
    this.proxyRegistry = new SubdomainProxyRegistry(() => this.gateway?.port ?? 0);
    this.portInspector = new PortInspectorService({
      repos: this.repos,
      processRegistry: this.processRegistry,
      proxyRegistry: this.proxyRegistry,
      getDaemonPort: () => this.gateway?.port ?? 0,
      scanner: options?.portScanner,
    });
    this.breaker = new CircuitBreaker(this.sqlite, this.repos, this.journal, this.decisionGate);
    this.stallDetector = new StallDetector(this.repos, this.journal, this.decisionGate);
    this.networkRecovery = new NetworkRecoveryManager({
      ...options?.networkRecoveryOptions,
      recoveryRepo: this.repos.recovery,
    });
    this.diffService = new DiffService(this.repos, this.journal);
    this.fsService = new LocalFsService(this.repos, undefined, undefined, this.paths.annaHome);
    this.webLinkTitleService = new WebLinkTitleService();
    this.hookService = new HookService(this.repos, this.journal, () => this.getEndpointEnv());
    this.updateService = new UpdateService({
      journal: this.journal,
      buildMetaPath: options?.buildMetaPath,
      prebuiltDir: options?.prebuiltDir,
      spawnUpgrade: options?.spawnUpgrade,
      currentVersion: this.version,
      fetchFn: options?.updateFetch,
      getActiveTurnCount: () =>
        Math.max(
          this.commandBus?.countActiveTurns() ?? 0,
          this.traceService?.runningTurns().length ?? 0,
        ),
      onDrainBarrierChanged: (active) => {
        this.commandBus?.setUpdateDrainBarrier(active);
      },
    });
    this.gcReaper = new GcReaper(this.repos, {
      annaHome: this.paths.annaHome,
      dataDir: this.paths.dataDir,
      logsDir: this.paths.logsDir,
      archiveDir: this.paths.archiveDir,
      sqlite: this.sqlite,
      isIdle: () =>
        (this.commandBus?.countActiveTurns() ?? 0) === 0 &&
        (this.traceService?.runningTurns().length ?? 0) === 0,
    });

    const urlProvider = {
      getHttpUrl: () => this.gateway.httpUrl,
      getAuthToken: () => this.authToken,
    };

    this.projectService = new ProjectService(
      this.sqlite,
      this.repos,
      this.journal,
      urlProvider,
      this.paths,
    );
    this.projectService.setReleaseSyncProvider((rec) =>
      this.releaseService.computeProjectReleaseSyncSummary(rec),
    );
    this.taskCardService.setOnProjectUpdated((projRec) => {
      const summary = this.projectService.toProjectSummary(projRec);
      this.journal.append({
        type: "project.updated",
        projectId: projRec.id,
        payload: { project: summary },
      });
    });

    this.planService = new PlanService({
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
    });

    this.mergePipeline = new MergePipeline({
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
      diffService: this.diffService,
      processRegistry: this.processRegistry,
      ptyHub: this.ptyHub,
      taskCards: this.taskCardService,
      onPostMerge: async (projectId) => {
        const unlocked = await this.planService.unlockReadySteps(projectId);
        void this.updateService.checkStatus(true).catch(() => {});
        const orchestration = this.repos.settings.getFullSettings().orchestrationSettings;
        if (orchestration?.releaseMode === "auto_on_merge") {
          try {
            const preview = await this.releaseService.previewRelease(projectId);
            if (preview.canRelease) {
              await this.releaseService.confirmRelease({
                projectId,
                summaryMd: "合入即自动发版 (releaseMode = auto_on_merge)",
                skipPrebuiltCheck: true,
              });
            }
          } catch (err) {
            console.warn(`[annad] auto_on_merge release failed for ${projectId}:`, err);
          }
        }
        return { unlockedStepCodes: unlocked.unlockedStepCodes };
      },
    });

    this.commandBus = new CommandBus({
      paths: this.paths,
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
      scratchpadService: this.scratchpadService,
      taskCardService: this.taskCardService,
      releaseService: this.releaseService,
      skillsService: this.skillsService,
      driverFactory: this.driverFactory,
      processRegistry: this.processRegistry,
      ptyHub: this.ptyHub,
      mcpGateway: this.mcpGateway,
      coalescer: this.coalescer,
      breaker: this.breaker,
      stallDetector: this.stallDetector,
      decisionGate: this.decisionGate,
      diffService: this.diffService,
      mergePipeline: this.mergePipeline,
      projectService: this.projectService,
      getHttpUrl: () => this.gateway.httpUrl,
      getAuthToken: () => this.authToken,
      traces: this.traceService,
      listCliSupply: () => this.cliRegistry.list(false),
      networkRecovery: this.networkRecovery,
      fastshManager: this.fastshManager,
      cargoCacheManager: this.cargoCacheManager,
      customToolsService: this.customToolsService,
      getVisualReviewService: () => this.visualReviewService,
      joinCoordinator: this.featureFlags.v2Orchestration ? this.joinCoordinator : undefined,
      modelCooldownLedger: this.featureFlags.v2Orchestration ? this.modelCooldownLedger : undefined,
      memoryV2Service: this.featureFlags.v2Memory ? this.memoryV2Service : undefined,
      featureFlags: this.featureFlags,
    });

    this.fastshManager.setWorkerReloadHooks({
      reconcileWorkers: (hash) => this.commandBus.reconcileFastshWorkers(hash),
      getPendingRunningWorkersCount: (hash) =>
        this.commandBus.countPendingRunningFastshWorkers(hash),
    });

    this.cliUpdateService = new CliUpdateService({
      cliRegistry: this.cliRegistry,
      journal: this.journal,
      isCliBusy: (cli) => this.isCliBusy(cli),
      ...options?.cliUpdateOptions,
    });

    this.cliInstallService = new CliInstallService({
      cliRegistry: this.cliRegistry,
      journal: this.journal,
      onPostInstall: (_cli, drivers) => {
        if (autoBindInitialDefaultsFromSupply(this.repos, drivers)) {
          const updated = this.repos.settings.getFullSettings();
          this.journal.append({ type: "settings.updated", payload: { settings: updated } });
        }
      },
      ...options?.cliInstallOptions,
    });
    this.disposeTraceTurnEnded = this.traceService.onTurnEnded((summary) => {
      this.coalescer.clearTurnStreams(summary.turnId);
      this.cliUpdateService.onCliIdleCheck(summary.cli);
      this.updateService.onActivityIdleCheck();
    });
    this.disposeCommandBusTurnCleared = this.commandBus.onTurnCleared((cli) => {
      this.cliUpdateService.onCliIdleCheck(cli);
      this.updateService.onActivityIdleCheck();
      this.scheduleIdleMemoryTrim();
    });

    this.lifecycleService = new LifecycleService({
      paths: this.paths,
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
      diffService: this.diffService,
      processRegistry: this.processRegistry,
      ptyHub: this.ptyHub,
      planService: this.planService,
      mergePipeline: this.mergePipeline,
      skillsService: this.skillsService,
      cargoCacheManager: this.cargoCacheManager,
      customToolsService: this.customToolsService,
      proxyRegistry: this.proxyRegistry,
      decisionGate: this.decisionGate,
      runSubAgentTurn: (input) => this.commandBus.runSubAgentTurn(input),
      abortSubAgentTurn: (id, reason) => this.commandBus.abortSubAgentTurn(id, reason),
      hasLiveTurn: (id) => this.commandBus.hasLiveSubAgentTurn(id),
      getActiveTurnId: (id) => this.commandBus.getActiveSubAgentTurnId(id),
      joinCoordinator: this.featureFlags.v2Orchestration ? this.joinCoordinator : undefined,
      modelCooldownLedger: this.featureFlags.v2Orchestration ? this.modelCooldownLedger : undefined,
      probeEnabled: this.featureFlags.v2Probe,
      resolveCliSupply: async () => {
        const items = await this.cliRegistry.list(false);
        return items.map((item) => ({
          id: item.id,
          installed: item.installed || this.driverFactory.hasDriverOverride(item.id),
          defaultModelId: item.defaultModelId,
        }));
      },
      requestGitInitDecision: (projectId) => {
        void this.commandBus.requestGitInitDecision(projectId).catch(() => {});
      },
      waitForPendingGitInit: (projectId) => this.commandBus.waitForPendingGitInit(projectId),
      onHookEvent: (event, projectId, payload) => {
        void this.hookService.triggerEvent(event, { projectId, payload });
      },
    });
    this.planService.setDependencyChecker((projectId, dependsOn) =>
      this.lifecycleService.areDependenciesSatisfied(projectId, dependsOn),
    );

    this.arenaService = new ArenaService({
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
      diffService: this.diffService,
      lifecycle: this.lifecycleService,
      mergePipeline: this.mergePipeline,
      onArenaWinnerMerged: async (projectId) => {
        await this.planService.unlockReadySteps(projectId);
        void this.updateService.checkStatus(true).catch(() => {});
      },
    });

    this.pluginAgentService = new PluginAgentService({
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
      driverFactory: this.driverFactory,
      paths: this.paths,
      processRegistry: this.processRegistry,
    });

    this.sideThreadService = new SideThreadService({
      repos: this.repos,
      journal: this.journal,
      driverFactory: this.driverFactory,
      paths: this.paths,
      processRegistry: this.processRegistry,
    });

    this.visualReviewService = new VisualReviewService({
      journal: this.journal,
      processRegistry: this.processRegistry,
      getGatewayPort: () => this.gateway?.port ?? 0,
      discoverLiveUrlsForProject: async (projectId, excludePorts) => {
        const proj = this.repos.projects.getById(projectId);
        const projName = proj?.name ?? null;
        const now = Date.now();
        const results: import("@anna/shared").VisualReviewDiscoveredTargetDTO[] = [];
        const seenPorts = new Set<number>(excludePorts);

        // 1. Subdomain proxy routes explicitly registered for this project
        for (const route of this.proxyRegistry.list({ projectId })) {
          if (seenPorts.has(route.targetPort)) continue;
          seenPorts.add(route.targetPort);
          const url = `http://127.0.0.1:${route.targetPort}/`;
          const svcLabel = route.serviceName || route.subdomain || `127.0.0.1:${route.targetPort}`;
          results.push({
            label: `${svcLabel} (:${route.targetPort})`,
            relativePath: `127.0.0.1:${route.targetPort}`,
            dirPath: "",
            kind: "live_url",
            launchMode: "browser_proxy",
            targetUrl: url,
            port: route.targetPort,
            processName: route.serviceName ?? null,
            subAgentCode: route.subAgentCode ?? null,
            suggestedTitle: projName ? `${projName} · ${svcLabel}` : `预览 ${svcLabel}`,
            updatedAt: route.createdAt || now,
          });
        }

        // 2. Live OS TCP listening ports attributed to this project or its workers (skip in test env unless explicitly injected)
        if (process.env.NODE_ENV !== "test" && !process.env.BUN_TEST) {
          try {
            const { ports } = await this.portInspector.listListeningPorts({ projectId });
            for (const p of ports) {
              if (p.projectId !== projectId) continue;
              if (seenPorts.has(p.port)) continue;
              if (p.ownerKind === "annad" || p.ownerKind === "external") continue;
              seenPorts.add(p.port);
              const url = `http://127.0.0.1:${p.port}/`;
              const procLabel = p.subAgentCode
                ? `${p.subAgentCode} · ${p.processName}`
                : p.processName;
              results.push({
                label: `${procLabel} (:${p.port})`,
                relativePath: `127.0.0.1:${p.port}`,
                dirPath: "",
                kind: "live_url",
                launchMode: "browser_proxy",
                targetUrl: url,
                port: p.port,
                processName: p.processName,
                subAgentCode: p.subAgentCode ?? null,
                suggestedTitle: projName
                  ? `${projName} · :${p.port}`
                  : `预览 127.0.0.1:${p.port}`,
                updatedAt: now,
              });
            }
          } catch {
            // Non-fatal: fallback cleanly to subdomain routes + filesystem discovery
          }
        }

        return results;
      },
      resolveSubAgentProjectId: (subAgentId) =>
        this.repos.subAgents.getById(subAgentId)?.projectId ?? null,
      resolveProject: (projectRef) => {
        const proj =
          this.repos.projects.getById(projectRef) ?? this.repos.projects.getByIdOrName(projectRef);
        return proj ? { id: proj.id, name: proj.name, rootPath: proj.rootPath } : null;
      },
      resolveTaskCard: (cardRef, projectId) => {
        const card =
          this.repos.taskCards.getById(cardRef) ??
          (projectId ? this.repos.taskCards.getByCode(projectId, cardRef) : null);
        return card
          ? {
              id: card.id,
              projectId: card.projectId,
              code: card.code,
              title: card.title,
              subAgentId: card.subAgentId,
            }
          : null;
      },
      resolveActiveTaskCardBySubAgent: (subAgentId) => {
        const card = this.repos.taskCards.findActiveBySubAgent(subAgentId);
        return card
          ? {
              id: card.id,
              projectId: card.projectId,
              code: card.code,
              title: card.title,
              subAgentId: card.subAgentId,
            }
          : null;
      },
      dispatchToConversation: async ({ conversationKey, text, deliveryMode, principal }) => {
        const parsed = parseConversationKey(conversationKey);
        if (!parsed) {
          throw new AnnaRpcError(
            "INVALID_PARAMS",
            `Invalid conversationKey for visual review auto-send: ${conversationKey}`,
            JSON_RPC_ERRORS.INVALID_PARAMS,
          );
        }
        const res = await this.commandBus.sendChat({
          channel: parsed.channel,
          ...(parsed.channel === "project" && parsed.id ? { projectId: parsed.id } : {}),
          ...(parsed.channel === "sub_agent" && parsed.id ? { subAgentId: parsed.id } : {}),
          text,
          ...(deliveryMode ? { deliveryMode } : {}),
          ...(principal ? { principal } : {}),
        });
        return {
          messageId: res.message?.id ?? null,
          turnId: res.turnId,
          queued: Boolean(res.queued || res.deferredToQueue),
        };
      },
      ...options?.visualReviewOptions,
    });

    this.pluginPackageService = new PluginPackageService({
      pluginsDir: this.paths.pluginsDir,
      journal: this.journal,
      listProjectRoots: () => {
        const roots: string[] = [];
        try {
          for (const p of this.repos.projects.list(false)) {
            if (p.rootPath?.trim()) roots.push(p.rootPath.trim());
          }
        } catch {
          // ignore db read errors during shutdown
        }
        const envRepo = process.env.ANNA_REPO_ROOT?.trim();
        if (envRepo) roots.push(envRepo);
        const buildMeta = process.env.ANNA_BUILD_META?.trim();
        if (buildMeta && existsSync(buildMeta)) {
          try {
            const parsed = JSON.parse(readFileSync(buildMeta, "utf8")) as { sourceRepoPath?: string };
            if (parsed.sourceRepoPath?.trim()) roots.push(parsed.sourceRepoPath.trim());
          } catch {
            // ignore malformed build-meta
          }
        }
        return roots;
      },
    });

    this.annaService = new AnnaService({
      paths: this.paths,
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
      cliRegistry: this.cliRegistry,
      skillsService: this.skillsService,
      taskCardService: this.taskCardService,
      driverFactory: this.driverFactory,
      processRegistry: this.processRegistry,
      mcpGateway: this.mcpGateway,
      coalescer: this.coalescer,
      breaker: this.breaker,
      projectService: this.projectService,
      getHttpUrl: () => this.gateway.httpUrl,
      getAuthToken: () => this.authToken,
      registerAbortController: (k, c) => this.commandBus.registerAbortController(k, c),
      clearAbortController: (k, c) => this.commandBus.clearAbortController(k, c),
      markTurnReplying: (k, c) => this.commandBus.markTurnReplying(k, c),
      clearTurnReplying: (k, c) => this.commandBus.clearTurnReplying(k, c),
      markTurnSettling: (k, c) => this.commandBus.markTurnSettling(k, c),
      registerForceCancel: (k, fn) => this.commandBus.registerForceCancel(k, fn),
      traces: this.traceService,
      networkRecovery: this.networkRecovery,
      customToolsService: this.customToolsService,
      memoryV2Service: this.featureFlags.v2Memory ? this.memoryV2Service : undefined,
      modelCooldownLedger: this.featureFlags.v2Orchestration ? this.modelCooldownLedger : undefined,
      featureFlags: this.featureFlags,
    });

    this.schedulerService = new SchedulerService({
      repos: this.repos,
      journal: this.journal,
      processRegistry: this.processRegistry,
      getEndpointEnv: () => this.getEndpointEnv(),
      dispatchPrompt: (input) => this.commandBus.dispatchScheduledTurn(input),
    });

    this.lifecycleService.bindArenaService(this.arenaService);
    this.lifecycleService.bindTaskCardService(this.taskCardService);
    this.commandBus.bindOrchestrators({
      anna: this.annaService,
      plan: this.planService,
      lifecycle: this.lifecycleService,
      arena: this.arenaService,
      scheduler: this.schedulerService,
    });
    this.commandBus.setPortsSummaryProvider(async () => {
      const routes = this.proxyRegistry.list();
      const { ports } = await this.portInspector.listListeningPorts({ onlyAnnaOwned: true });
      const lines: string[] = ["**实时端口归因与 `*.localhost` 预览路由（零 Token 带外查询）**"];
      if (routes.length > 0) {
        lines.push("", "**`*.localhost` 反代路由**");
        for (const r of routes.slice(0, 12)) {
          lines.push(`- ${r.url} → \`127.0.0.1:${r.targetPort}\`${r.subAgentCode ? ` (${r.subAgentCode})` : ""}`);
        }
      } else {
        lines.push("- 当前无已注册 `*.localhost` 反代路由。");
      }
      if (ports.length > 0) {
        lines.push("", "**ANNA 归属监听端口**");
        for (const p of ports.slice(0, 15)) {
          lines.push(
            `- \`:${p.port}\` PID \`${p.pid}\` (${p.processName}) · ${p.ownerKind}${p.subAgentCode ? `:${p.subAgentCode}` : p.projectName ? `:${p.projectName}` : ""}${p.subdomainUrl ? ` → ${p.subdomainUrl}` : ""}`,
          );
        }
      } else {
        lines.push("- 当前未检测到 ANNA 归属的监听端口。");
      }
      return lines.join("\n");
    });

    this.releaseService.setReleaseAgentLauncher(
      async ({ project, release, profile, preview, previousVersion, versionSourceUpdated }) => {
        const existingAgents = this.repos.subAgents.list({
          projectId: project.id,
          includeArchived: false,
        });
        let agent = existingAgents.find(
          (sa) =>
            (sa.roleId === "role_release" ||
              sa.code.toUpperCase() === "RELEASE" ||
              sa.code.toUpperCase() === "RELEASE-WORKER") &&
            !sa.merged &&
            sa.archivedAt == null &&
            (sa.status === "waiting" || sa.status === "review" || sa.status === "failed"),
        );
        const isPreview = release.settlesCards === false || release.profileKind === "preview";
        const releaseTitle = isPreview
          ? `${release.code} ${profile.name} 预览构建`
          : `${release.code} ${profile.name} 发版`;
        if (agent) {
          agent = this.repos.subAgents.update(agent.id, {
            activeReleaseId: release.id,
            taskTitle: releaseTitle,
          })!;
          this.journal.append({
            type: "subagent.updated",
            projectId: project.id,
            subAgentId: agent.id,
            payload: { subAgent: agent },
          });
        } else {
          // Lazy instantiation: automatically apply global built-in `RELEASE` role template (Gemini Helium High)
          // when the project does not yet have a standing `RELEASE-WORKER` slot.
          const releaseRole = this.repos.roleProfiles
            .list()
            .find((r) => r.id === "role_release" || r.code.toUpperCase() === "RELEASE");
          agent = await this.lifecycleService.spawnSubAgent({
            projectId: project.id,
            code: "RELEASE-WORKER",
            taskTitle: releaseTitle,
            isolationMode: releaseRole?.isolationMode ?? "direct",
            ...(releaseRole ? { roleId: releaseRole.id } : {}),
            activeReleaseId: release.id,
            autoStart: false,
          });
        }

        const prompt = buildReleaseAgentPrompt({
          release,
          profile,
          preview,
          previousVersion,
          versionSourceUpdated,
        });

        // Run asynchronously without blocking release.confirm so UI immediately displays `R-xxx 发版中…`
        void this.commandBus
          .runSubAgentTurn({
            subAgentId: agent.id,
            prompt,
            freshSession: true,
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.repos.subAgents.update(agent!.id, { activeReleaseId: null });
            this.releaseService.onReleaseAgentFinished({
              releaseId: release.id,
              subAgentId: agent!.id,
              succeeded: false,
              errorMessage: msg,
            });
          });

        return { subAgentId: agent.id };
      },
    );

    this.startupRecovery = new StartupRecoveryCoordinator({
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
      breaker: this.breaker,
      diffService: this.diffService,
      networkRecovery: this.networkRecovery,
      commandBus: this.commandBus,
      taskCardService: this.taskCardService,
      crashSnapshot,
      options: options?.startupRecoveryOptions,
      resumeInterruptedWorker: (subAgentId) => {
        this.lifecycleService.resumeInterruptedWorker(subAgentId, { restartAutoResume: true });
      },
    });

    const preferredPort = options?.port ?? Number(process.env.ANNA_PORT ?? 48219);
    this.remoteStore = new RemoteConfigStore(
      join(this.paths.dataDir, "remote-config.json"),
      preferredPort,
    );
    this.remoteService = new RemoteService({
      store: this.remoteStore,
      journal: this.journal,
      getPort: () => this.gateway?.port ?? preferredPort,
      defaultPairingTtlMs: options?.remotePairingTtlMs,
      now: options?.remoteNow,
    });
    this.remotePeerManager = new RemotePeerManager({
      store: this.remoteStore,
      journal: this.journal,
      heartbeatIntervalMs: options?.remotePeerHeartbeatIntervalMs,
      probeTimeoutMs: options?.remotePeerProbeTimeoutMs,
      enableHeartbeat:
        options?.remotePeerHeartbeatIntervalMs !== undefined ? true : this.startBackgroundTimers,
    });
    this.collabBus = new CollabBusService({
      sqlite: this.sqlite,
      repos: this.repos,
      journal: this.journal,
      federationTransport: {
        getLocalHostId: () => this.remoteStore.get().hostId,
        sendFederatedDispatch: (input) => this.remotePeerManager.sendFederatedDispatch(input),
      },
      localExecutor: {
        executeLocalDispatch: async (dispatch) => {
          // R2-P0-07: Real local dispatch execution — either deliver prompt to pre-bound targetSubAgentId,
          // or spawn an appropriately isolated Worker (worktree when git-ready & writable) and actually start it!
          if (dispatch.targetSubAgentId) {
            const bound = this.repos.subAgents.getById(dispatch.targetSubAgentId);
            if (!bound) return null;
            try {
              await this.commandBus.sendChat({
                channel: "sub_agent",
                projectId: bound.projectId,
                subAgentId: bound.id,
                text: dispatch.promptMd,
                suppressOob: true,
              });
              return { subAgentId: bound.id, started: true };
            } catch {
              return { subAgentId: bound.id, started: false };
            }
          }
          const proj = this.repos.projects.getById(dispatch.projectId);
          if (!proj) return null;
          const profile = dispatch.profileId
            ? resolveUnifiedRoleOrProfile(this.repos, dispatch.profileId)
            : null;
          const gitReady = await isProjectGitReady(proj.rootPath).catch(() => false);
          const isolationMode =
            profile?.isolationMode === "direct"
              ? "direct"
              : gitReady
                ? "worktree"
                : "direct";
          const sa = await this.lifecycleService.spawnSubAgent({
            projectId: proj.id,
            taskTitle: dispatch.taskTitle,
            specMd: dispatch.promptMd,
            ...(profile
              ? {
                  ...(profile.roleId ? { roleId: profile.roleId } : {}),
                  profileId: dispatch.profileId ?? profile.id,
                }
              : {}),
            isolationMode,
            autoStart: true,
          });
          return { subAgentId: sa.id, started: true };
        },
      },
    });
    // R2-P0-07: Wire Idle-Edge Delivery draining whenever a conversation turn completes!
    this.commandBus.onTurnCleared(() => {
      try {
        if (!this.commandBus.isConversationBusy("anna:global")) {
          this.collabBus.drainIdleEdgePointers("anna:global", true);
        }
      } catch {
        // non-fatal during shutdown
      }
    });
    this.presenceRouter = new PresenceRouter({ sqlite: this.sqlite });
    this.gitForge = new GitForgeService({
      repos: this.repos,
      lifecycle: this.lifecycleService,
    });
    this.terminalAgentHooks = new TerminalAgentHooksRegistry();
    this.eventLoopLagRing = new EventLoopLagRing();
    this.diagnosticsService = new DiagnosticsService({
      dataDir: this.paths.dataDir,
      lagRing: this.eventLoopLagRing,
      collectSnapshot: () => ({
        daemonVersion: this.version,
        uptimeMs: Date.now() - this.startedAt,
        mcpHealth: this.mcpGateway.getHealthSummary(),
        proxyRoutesCount: this.proxyRegistry.list().length,
        activeProcesses: this.processRegistry.countActiveProcesses(),
        projectsCount: this.repos.projects.list(false).length,
        subAgentsCount: this.repos.subAgents.list({ includeArchived: false }).length,
        pendingDecisionsCount: this.repos.decisions.listPending().length,
      }),
    });
    this.pluginV2Runtime = new PluginV2Runtime({ sqlite: this.sqlite });

    this.rpcRouter = new RpcRouter(this.buildRpcHandlers());
    this.relayBridge = new RelayBridge({
      remoteService: this.remoteService,
      rpcRouter: this.rpcRouter,
      journal: this.journal,
      hostAuthToken: this.authToken,
      onDevicePresenceChanged: () => this.remoteService.notifyDevicePresenceChanged(),
      onClientDisconnected: (clientId) => this.presenceRouter.removeClient(clientId),
    });

    const initialHost =
      options?.host ?? (this.remoteStore.get().lanEnabled ? "0.0.0.0" : "127.0.0.1");
    const defaultRepoRoot = resolve(import.meta.dir, "../../..");
    const defaultMobileDistDir = resolve(defaultRepoRoot, "apps/mobile-demo/dist");

    this.gateway = new HttpWsGateway({
      host: initialHost,
      preferredPort,
      authToken: this.authToken,
      version: this.version,
      startedAt: this.startedAt,
      repos: this.repos,
      journal: this.journal,
      rpcRouter: this.rpcRouter,
      mcpGateway: this.mcpGateway,
      ptyHub: this.ptyHub,
      proxyRegistry: this.proxyRegistry,
      annaHome: this.paths.annaHome,
      uploadsDir: this.paths.uploadsDir,
      remoteService: this.remoteService,
      mobileDistDir: options?.mobileDistDir !== undefined ? options.mobileDistDir : defaultMobileDistDir,
      // Only explicit options short-circuit the gateway's portable/dev APK search chain
      // (a fixed `import.meta.dir`-relative root breaks in the portable nsh/annad.js bundle).
      mobileApkOptions: options?.mobileApkOptions ?? null,
      mobileApkDir: options?.mobileApkDir ?? null,
      resolveRequestIp: options?.resolveRequestIp,
      onDevicePresenceChanged: () => this.remoteService.notifyDevicePresenceChanged(),
      onClientDisconnected: (clientId) => this.presenceRouter.removeClient(clientId),
      onPluginInstallIntent: (filePath, desktopClientCount) =>
        this.pluginPackageService.requestInstallIntent(filePath, desktopClientCount),
      onReloadBuildMeta: () => this.updateService.reloadBuildMeta(),
      onGracefulStop: () => this.requestShutdownAll({ confirmInterruptRunning: true }),
      getAnnaMainChatState: () => {
        const busy = this.commandBus.isConversationBusy("anna:global");
        const settingsStatus = this.repos.settings.get().annaStatus;
        return {
          annaStatus: busy ? "running" : settingsStatus,
          busy,
          queuedCount: this.repos.chatQueue.count("anna:global"),
        };
      },
      getRemoteBriefingPayload: () =>
        buildLocalRemoteBriefingPayload({
          projects: this.projectService.listProjects(false),
          cards: this.taskCardService.listCards({
            statuses: [...REMOTE_BRIEFING_FETCH_STATUSES],
            limit: 200,
          }),
          releases: this.repos.releases.list({ limit: 50 }),
        }),
      portRetryAttempts: options?.portRetryAttempts,
      portRetryDelayMs: options?.portRetryDelayMs,
    });

    this.releaseService.setMobileApkTargetDirProvider(() => this.gateway.getMobileOtaSyncTargetDir());

    this.remoteService.setHooks({
      getRelayState: () => this.relayBridge.getState(),
      getDevicePresence: (deviceId) => {
        const lanAt = this.gateway.getActiveDeviceConnectedAt(deviceId);
        const relayAt = this.relayBridge.getActiveDeviceConnectedAt(deviceId);
        if (lanAt !== null && relayAt !== null) {
          return { online: true, transport: relayAt > lanAt ? "relay" : "lan" };
        }
        if (lanAt !== null) return { online: true, transport: "lan" };
        if (relayAt !== null) return { online: true, transport: "relay" };
        return { online: false, transport: null };
      },
      onConfigChanged: ({ hostNameChanged, lanChanged, relayChanged }) => {
        const cfg = this.remoteStore.get();
        if (hostNameChanged) {
          this.relayBridge.notifyHostNameChanged(cfg.hostName);
        }
        if (lanChanged && this.started && !options?.host) {
          const targetHost = cfg.lanEnabled ? "0.0.0.0" : "127.0.0.1";
          // Defer gateway rebind by a short tick so the triggering RPC response
          // (e.g. remote.createPairing / remote.updateConfig) flushes before WS closes.
          setTimeout(() => {
            if (!this.started) return;
            try {
              this.gateway.rebindHost(targetHost);
            } catch {
              // ignore rebind errors during shutdown
            }
          }, 50);
        }
        if (relayChanged) {
          this.relayBridge.syncWithConfig();
        }
      },
      onDeviceAdded: () => {
        this.relayBridge.wakeIfNeeded();
      },
      onDeviceRevoked: (deviceId) => {
        this.gateway.disconnectDevice(deviceId);
        this.relayBridge.kickDevice(deviceId);
      },
      onPairingCreated: (offer) => {
        this.relayBridge.registerPairingOffer(offer);
      },
      onPairingConsumed: (pairingCode) => {
        this.relayBridge.revokePairingOffer(pairingCode);
      },
    });
  }

  public start(): DaemonDiscoveryInfo {
    if (this.started) {
      return this.getDiscoveryInfo();
    }
    if (!this.startBackgroundTimers) {
      // Test / deterministic mode: run boot backfills synchronously so callers see settled state immediately.
      this.projectService.backfillMissingLogos({ includeArchived: true });
      this.lifecycleService.backfillArchivedMergedChecklists();
      this.releaseService.backfillChannelWatermarksOnBoot();
      this.releaseService.archiveExpiredReleases();
    }
    this.taskCardService.backfillActiveWorkersOnBoot();
    this.taskCardService.reconcileZombieCardsOnBoot();
    this.releaseService.reconcileStalePackagingReleasesOnBoot();
    this.themeService.initialize();
    this.themeService.startWatching();
    this.gateway.start();
    this.hookService.startListening();
    this.relayBridge.start();
    this.remotePeerManager.start();
    // P0-11/12/13: Real EventJournal bridge -> PresenceRouter, CollabBus completion hooks, & PluginV2 closed-set bus
    if (!this.disposeWaveJournalBridge) {
      this.disposeWaveJournalBridge = this.journal.subscribe((ev) => {
        if (!this.started) return;
        const payload = (ev.payload && typeof ev.payload === "object"
          ? ev.payload
          : {}) as Record<string, unknown>;
        if (ev.type === "decision.created") {
          const card = payload.card as
            | {
                id?: string;
                title?: string;
                projectId?: string;
                subAgentId?: string | null;
                kind?: string;
                actionHint?: string | null;
              }
            | undefined;
          this.pluginV2Runtime.publishClosedEvent("decision.opened", {
            decisionId: card?.id ?? null,
            projectId: ev.projectId ?? card?.projectId ?? null,
            title: card?.title ?? "",
          });
          const notifyBody =
            card?.kind === "user_action"
              ? card.actionHint
                ? `需人工介入：${card.actionHint}`
                : "需要人工处理外部阻塞后继续"
              : "项目需要人工决策确认";
          void this.presenceRouter
            .routeAndDispatch({
              kind: "decision_required",
              title: card?.title ?? "ANNA 需要你拍板",
              body: notifyBody,
              scope: card?.subAgentId
                ? `sub_agent:${card.subAgentId}`
                : ev.projectId
                  ? `project:${ev.projectId}`
                  : "anna:global",
              ...(ev.projectId ? { projectId: ev.projectId } : {}),
              ...(card?.subAgentId ? { subAgentId: card.subAgentId } : {}),
              ...(card?.id ? { decisionId: card.id } : {}),
            })
            .catch(() => {});
        } else if (ev.type === "subagent.updated") {
          const sa = payload.subAgent as {
            id?: string;
            code?: string;
            status?: string;
            projectId?: string;
            lastErrorMessage?: string | null;
          } | undefined;
          if (sa?.id && sa.status) {
            this.pluginV2Runtime.publishClosedEvent("worker.statusChanged", {
              subAgentId: sa.id,
              projectId: sa.projectId ?? ev.projectId ?? null,
              status: sa.status,
            });
            // P0-11: Automatically reflect Worker terminal transitions onto bound CollabBus dispatches
            if (sa.status === "review" || sa.status === "ok" || sa.status === "failed") {
              try {
                const boundDispatch = this.collabBus.findActiveDispatchBySubAgentId(sa.id);
                if (boundDispatch) {
                  if (sa.status === "failed") {
                    this.collabBus.failDispatch({
                      dispatchId: boundDispatch.id,
                      errorMessage: sa.lastErrorMessage || `Worker ${sa.code ?? sa.id} failed`,
                    });
                  } else {
                    this.collabBus.completeDispatch({
                      dispatchId: boundDispatch.id,
                      summary: `Worker ${sa.code ?? sa.id} transitioned to ${sa.status}`,
                    });
                  }
                }
              } catch {
                // ignore concurrent state transitions
              }
            }
            if (sa.status === "review" || sa.status === "failed") {
              void this.presenceRouter
                .routeAndDispatch({
                  kind: sa.status === "failed" ? "worker_failed" : "worker_review",
                  title:
                    sa.status === "failed"
                      ? `Worker ${sa.code ?? sa.id} 执行异常`
                      : `Worker ${sa.code ?? sa.id} 已完工待审`,
                  body: sa.lastErrorMessage || `状态更新为 ${sa.status}`,
                  scope: `sub_agent:${sa.id}`,
                  ...(sa.projectId ? { projectId: sa.projectId } : {}),
                  subAgentId: sa.id,
                })
                .catch(() => {});
            }
          }
        } else if (ev.type === "taskCard.created" || ev.type === "taskCard.updated") {
          const card = payload.card as { id?: string; code?: string; status?: string } | undefined;
          this.pluginV2Runtime.publishClosedEvent("taskCard.updated", {
            cardId: card?.id ?? null,
            code: card?.code ?? null,
            status: card?.status ?? null,
            projectId: ev.projectId ?? null,
          });
        } else if (ev.type === "worktree.mergeProgress") {
          const mp = payload as { step?: number; status?: string; detail?: string };
          if (mp.step === 4 && mp.status === "PASS") {
            this.pluginV2Runtime.publishClosedEvent("merge.completed", {
              projectId: ev.projectId ?? null,
              subAgentId: ev.subAgentId ?? null,
              detail: mp.detail ?? "",
            });
          }
        }
      });
    }
    this.started = true;

    if (this.startBackgroundTimers) {
      this.eventLoopLagRing.start(1000);
      // The Antigravity tier arrives with the (async) ACP catalog probe → re-probe + broadcast the
      // account. Background-only: test daemons keep a deterministic event journal.
      this.disposeTierListener = onAntigravityTierChanged(() => {
        if (!this.started) return;
        void this.cliAccountService.accountStatus("antigravity").catch(() => {});
      });
      this.gcReaper.start(30_000);
      // IdleWorkerReaper auto-archive is permanently disabled: Agents are persistent entities
      // and only leave the active list when explicitly archived or discarded.
      this.stallDetector.start(15_000);
      this.schedulerService.start(10_000);
      this.updateService.start(60_000);
      this.releaseArchiveTimer = setInterval(() => {
        if (!this.started) return;
        try {
          this.releaseService.archiveExpiredReleases();
        } catch {
          // best-effort configurable release auto-archive sweep
        }
      }, 60_000);
      this.releaseArchiveTimer.unref?.();
    }

    const info = this.getDiscoveryInfo();
    this.onListeningHook?.(info);
    // Always refresh dynamic endpoint.cmd so hooks & long-lived sessions follow port/token restarts
    writeEndpointCmdScript(this.paths, info);
    if (this.writeDiscoveryFile) {
      // Atomic temp+rename: a desktop reading mid-write never sees a truncated file.
      writeDiscoveryFileAtomic(this.paths.daemonJsonPath, info);
    }
    // Pre-warm local CLI supply & real model catalog in background so first system.hello is instant
    if (this.startBackgroundTimers) {
      void this.cliRegistry.list(false).catch(() => {});
      // Defer multi-repo sync git backfill (rev-list / logo scan / release archive) out of pre-listen boot path
      this.bootBackfillTimer = setTimeout(() => {
        this.bootBackfillTimer = null;
        if (!this.started) return;
        try {
          this.projectService.backfillMissingLogos({ includeArchived: true });
          this.lifecycleService.backfillArchivedMergedChecklists();
          this.releaseService.backfillChannelWatermarksOnBoot();
          this.releaseService.archiveExpiredReleases();
        } catch {
          // best-effort deferred boot backfill
        }
      }, 3_000);
      this.bootBackfillTimer.unref?.();
      // Delayed silent non-blocking check so Settings immediately displays available CLI updates
      this.cliUpdateService.scheduleStartupCheck(8_000);
      // Defer WAL checkpoint truncate & memory trim well past first-screen cold boot (15s vs 2s)
      this.bootTrimTimer = setTimeout(() => {
        this.bootTrimTimer = null;
        if (!this.started) return;
        try {
          this.journal.trimToRetention();
          this.repos.messages.offloadLegacyInlineAttachments(this.paths.uploadsDir, 100);
          this.repos.messages.stripLegacyMetaTraceBatch(200);
          this.sqlite.checkpointTruncate();
          if (
            (this.commandBus?.countActiveTurns() ?? 0) === 0 &&
            (this.traceService?.runningTurns().length ?? 0) === 0
          ) {
            this.sqlite.runIdleVacuumMaintenance({ isIdle: true });
          }
          this.sqlite.shrinkMemory();
        } catch {
          // best-effort boot housekeeping
        }
        trimDaemonMemory();
      }, 15_000);
      this.bootTrimTimer.unref?.();
    }
    // Startup auto-recovery: runs asynchronously without blocking daemon startup.
    void this.startupRecovery.triggerAsync().catch((err) => {
      console.warn("[annad] startup recovery failed:", err);
    });
    return info;
  }

  /** Returns `true` if any active ANNA / Captain / Sub-Agent / Meeting turn is using `cli`. */
  public isCliBusy(cli: CliDriverId): boolean {
    return this.traceService.hasRunningTurnForCli(cli) || this.commandBus.isCliActive(cli);
  }

  /** Awaits the asynchronous startup recovery scan (helpful for deterministic tests). */
  public async waitForStartupRecovery(): Promise<StartupRecoveryReport | null> {
    const p = this.startupRecovery.getRunPromise();
    return p ? await p : null;
  }

  public getEndpointEnv(): Record<string, string> {
    return {
      ANNA_HOME: this.paths.annaHome,
      ANNA_ENDPOINT_SCRIPT: this.paths.endpointCmdPath,
      ANNA_PORT: String(this.gateway.port),
      ANNA_TOKEN: this.authToken,
      ANNA_BASE_URL: this.gateway.httpUrl,
      ANNA_WS_URL: this.gateway.wsUrl,
    };
  }

  public getDiscoveryInfo(): DaemonDiscoveryInfo {
    return {
      pid: process.pid,
      host: "127.0.0.1",
      port: this.gateway.port,
      token: this.authToken,
      wsUrl: this.gateway.wsUrl,
      httpUrl: this.gateway.httpUrl,
      version: this.version,
      startedAt: this.startedAt,
    };
  }

  private collectRunningAndInterruptedWorkers(): {
    runningWorkers: DaemonWorkerBriefDTO[];
    interruptedWorkers: DaemonWorkerBriefDTO[];
  } {
    const projectsById = new Map(this.repos.projects.list(true).map((p) => [p.id, p.name]));
    const activeTurnSubIds = new Set(this.commandBus.listActiveSubAgentIds());
    const runningWorkers: DaemonWorkerBriefDTO[] = [];
    const interruptedWorkers: DaemonWorkerBriefDTO[] = [];

    for (const sa of this.repos.subAgents.list({ includeArchived: false })) {
      if (sa.merged || sa.archivedAt != null) continue;
      if (["ok", "discarded", "archived", "pending_gc"].includes(sa.status)) continue;
      const projName = projectsById.get(sa.projectId) ?? sa.projectId;
      if (sa.status === "running" || activeTurnSubIds.has(sa.id)) {
        runningWorkers.push({
          id: sa.id,
          code: sa.code,
          projectId: sa.projectId,
          projectName: projName,
          taskTitle: sa.taskTitle,
          cliDriver: sa.cliDriver,
        });
      } else if (sa.status === "waiting" && sa.interruptedAt != null) {
        interruptedWorkers.push({
          id: sa.id,
          code: sa.code,
          projectId: sa.projectId,
          projectName: projName,
          taskTitle: sa.taskTitle,
          cliDriver: sa.cliDriver,
          interruptedAt: sa.interruptedAt,
        });
      }
    }
    return { runningWorkers, interruptedWorkers };
  }

  public getDetailedSystemStatus(): SystemStatusResult {
    const mcp = this.mcpGateway.getHealthSummary();
    const warmAcpSessions = this.driverFactory.countHealthyWarmSessions();
    const { runningWorkers, interruptedWorkers } = this.collectRunningAndInterruptedWorkers();
    return {
      pid: process.pid,
      port: this.gateway.port,
      uptimeMs: Date.now() - this.startedAt,
      sqliteWalSeq: this.journal.getLatestSeqId(),
      activeProcesses: this.processRegistry.countActiveProcesses(),
      mcpToolsCount: mcp.toolsCount,
      breakerActive: this.breaker.isActive(),
      totalCostUsd: this.repos.projects.getTotalCostUsd(),
      version: this.version,
      osPlatform: hostOsPlatform(),
      osRelease: hostOsRelease(),
      osArch: hostOsArch(),
      host: this.gateway.host,
      httpUrl: this.gateway.httpUrl,
      wsUrl: this.gateway.wsUrl,
      instanceId: this.instanceId,
      startedAt: this.startedAt,
      annaRunning: this.commandBus.isAnnaActive(),
      mcpHealthy: mcp.healthy,
      mcpActiveSessions: mcp.activeSessions,
      mcpHandshakedSessions: mcp.handshakedSessions,
      mcpTotalRequests: mcp.totalRequests,
      mcpTotalToolCalls: mcp.totalToolCalls,
      mcpLastError: mcp.lastError,
      warmAcpSessions,
      runningWorkersCount: runningWorkers.length,
      runningWorkers,
      interruptedWorkersCount: interruptedWorkers.length,
      interruptedWorkers,
    };
  }

  /**
   * Strategy A graceful Daemon hot-restart:
   * - Checks active `running` Workers count `N`; if `N > 0` and `!confirmInterruptRunning`, returns
   *   `confirmation_required` with the running Worker list without mutating state.
   * - Once confirmed (or when `N === 0`), gracefully aborts all active turns, reaps child processes &
   *   warm pools, settles running Workers into `waiting` (`interruptedAt` + `interruptedPrompt` persisted),
   *   flushes the RPC response, and hands off to `onHotRestartHook` (or `stop()`). On boot the
   *   `StartupRecoveryCoordinator` auto-resumes those with an unfinished checklist in place (C-028,
   *   ≤ 2 consecutive auto-resumes per round); the rest stay 1-click resumable.
   */
  public async requestHotRestart(input?: {
    confirmInterruptRunning?: boolean;
  }): Promise<SystemHotRestartResult> {
    const { runningWorkers } = this.collectRunningAndInterruptedWorkers();
    const confirmInterrupt = Boolean(input?.confirmInterruptRunning);

    if (runningWorkers.length > 0 && !confirmInterrupt && !this.hotRestartInFlight) {
      return {
        status: "confirmation_required",
        previousPid: process.pid,
        port: this.gateway.port,
        runningWorkersCount: runningWorkers.length,
        runningWorkers,
        interruptedWorkersCount: 0,
        interruptedWorkerIds: [],
      };
    }

    if (this.hotRestartInFlight) {
      return {
        status: "restarting",
        previousPid: process.pid,
        port: this.gateway.port,
        runningWorkersCount: runningWorkers.length,
        runningWorkers,
        interruptedWorkersCount: runningWorkers.length,
        interruptedWorkerIds: runningWorkers.map((w) => w.id),
      };
    }
    this.hotRestartInFlight = true;

    // 1. Freeze new turn dispatches and snapshot original prompts of all running Workers before aborting.
    this.commandBus.beginShutdown();
    const promptSnapshot = new Map<string, string>();
    for (const w of runningWorkers) {
      const convKey = conversationKeyFor("sub_agent", w.projectId, w.id);
      const rec = this.repos.recovery.getByConversationKey(convKey);
      const sa = this.repos.subAgents.getById(w.id);
      const prompt = rec?.originalPrompt?.trim() || sa?.taskSpecMd?.trim() || sa?.taskTitle?.trim() || w.taskTitle;
      promptSnapshot.set(w.id, prompt);
    }
    const annaWasRunning = this.commandBus.isAnnaActive();
    const annaWasReplying = this.commandBus.isTurnReplying("anna:global");
    const existingAnnaRecovery = this.repos.recovery.getByConversationKey("anna:global");
    let annaPromptSnapshot: string | null = null;
    if (annaWasRunning && existingAnnaRecovery?.status !== "cancelled") {
      if (
        existingAnnaRecovery &&
        (existingAnnaRecovery.status === "active" || existingAnnaRecovery.status === "resuming") &&
        existingAnnaRecovery.originalPrompt.trim().length > 0
      ) {
        annaPromptSnapshot = existingAnnaRecovery.originalPrompt;
      } else {
        const recentAnna = this.repos.messages.listHistory({ channel: "anna", limit: 12 }).messages;
        const lastHuman = [...recentAnna]
          .reverse()
          .find((m) => m.senderKind === "human" && m.contentMd.trim().length > 0);
        annaPromptSnapshot =
          lastHuman?.contentMd ?? "继续完成热重启前未完成的全局总控请求";
      }
    }
    const annaSidSnapshot =
      existingAnnaRecovery?.externalSid ?? this.repos.settings.getAnnaSidBinding().sid;

    // 2. Gracefully abort active turns and release all child processes & file handles.
    this.decisionGate.cancelAllWaiters();
    this.diffService.stopAll();
    this.ptyHub.closeAll();
    await this.commandBus.abortAllTurns({ forShutdown: true });
    await this.driverFactory.shutdown();
    await this.processRegistry.killAll();

    // 3. Persist interrupted Workers safely as `waiting` with `interruptedAt` + `interruptedPrompt` and mark
    //    recovery_tasks cancelled so the ledger never double-dispatches them; the C-028 interrupted-Worker
    //    phase of StartupRecoveryCoordinator resumes them in place on boot (else 1-click resume).
    const now = Date.now();
    const interruptedIds: string[] = [];
    this.sqlite.transaction(() => {
      if (annaWasRunning) {
        if (existingAnnaRecovery?.status !== "cancelled" && annaPromptSnapshot) {
          this.repos.recovery.markRestartPending({
            conversationKey: "anna:global",
            channel: "anna",
            projectId: null,
            subAgentId: null,
            turnId: existingAnnaRecovery?.turnId ?? null,
            originalPrompt: annaPromptSnapshot,
            externalSid: annaSidSnapshot,
            wasReplying: annaWasReplying || Boolean(existingAnnaRecovery?.wasReplying),
          });
          const placeholderSeq = this.journal.getLatestSeqId() + 1;
          const annaMsg = this.repos.messages.create({
            seqId: placeholderSeq,
            channel: "anna",
            senderKind: "system",
            senderName: "SYSTEM",
            subtag: "热重启中断",
            tone: "amber",
            contentMd:
              "Daemon 热重启已优雅中止当前主控回复，原会话上下文已完整保留；重启就绪后将自动续跑未完成请求。",
          });
          const annaMsgEv = this.journal.append({
            type: "chat.message",
            payload: { message: annaMsg },
          });
          this.sqlite.db
            .query("UPDATE messages SET seq_id = ? WHERE id = ?")
            .run(annaMsgEv.seqId, annaMsg.id);
        }
        this.repos.settings.setAnnaStatus("idle");
      }
      for (const w of runningWorkers) {
        const cur = this.repos.subAgents.getById(w.id);
        if (!cur || cur.merged || cur.archivedAt != null) continue;
        const convKey = conversationKeyFor("sub_agent", cur.projectId, cur.id);
        const settled = settleRunningChecklistOnWorkerExit(cur.checklist ?? [], "waiting");
        const updated = this.repos.subAgents.update(cur.id, {
          status: "waiting",
          pid: null,
          interruptedAt: now,
          interruptedPrompt: promptSnapshot.get(cur.id) ?? cur.taskTitle,
          ...(settled.changed ? { checklist: settled.items } : {}),
        });
        this.repos.recovery.markCancelled(convKey, {
          channel: "sub_agent",
          projectId: cur.projectId,
          subAgentId: cur.id,
        });
        if (updated) {
          interruptedIds.push(updated.id);
          const placeholderSeq = this.journal.getLatestSeqId() + 1;
          const msg = this.repos.messages.create({
            seqId: placeholderSeq,
            channel: "sub_agent",
            projectId: updated.projectId,
            subAgentId: updated.id,
            senderKind: "system",
            senderName: "SYSTEM",
            subtag: "热重启中断",
            tone: "amber",
            contentMd:
              "Daemon 热重启已优雅中止当前执行，原会话上下文与代码改动均已完整保留；重启就绪后将自动原位续跑未完成清单（连续自动续跑上限 2 次，超限后可一键续跑）。",
          });
          const msgEv = this.journal.append({
            type: "chat.message",
            projectId: updated.projectId,
            subAgentId: updated.id,
            payload: { message: msg },
          });
          this.sqlite.db.query("UPDATE messages SET seq_id = ? WHERE id = ?").run(msgEv.seqId, msg.id);
          this.journal.append({
            type: "subagent.updated",
            projectId: updated.projectId,
            subAgentId: updated.id,
            payload: { subAgent: updated },
          });
          const proj = this.repos.projects.getById(updated.projectId);
          if (proj) {
            this.taskCardService.onWorkerStatusMirror({
              project: proj,
              subAgent: updated,
              status: "waiting",
            });
          }
        }
      }
    });
    this.coalescer.flushNow();
    this.coalescer.clearAllStreams();

    // 4. Defer final gateway/SQLite close by a short tick so the WS RPC reply flushes to the client first.
    const port = this.gateway.port;
    setTimeout(() => {
      void (async () => {
        try {
          if (this.onHotRestartHook) {
            await this.onHotRestartHook();
          } else {
            await this.stop();
          }
        } catch (err) {
          console.error("[annad] Hot restart shutdown error:", err);
        }
      })();
    }, 60);

    return {
      status: "restarting",
      previousPid: process.pid,
      port,
      runningWorkersCount: runningWorkers.length,
      runningWorkers,
      interruptedWorkersCount: interruptedIds.length,
      interruptedWorkerIds: interruptedIds,
    };
  }

  public async resumeInterruptedWorkers(input?: {
    subAgentIds?: string[];
  }): Promise<SystemResumeInterruptedWorkersResult> {
    const filterSet =
      input?.subAgentIds && input.subAgentIds.length > 0 ? new Set(input.subAgentIds) : null;
    const { interruptedWorkers } = this.collectRunningAndInterruptedWorkers();
    const targets = filterSet
      ? interruptedWorkers.filter((w) => filterSet.has(w.id))
      : interruptedWorkers;

    const resumedWorkerIds: string[] = [];
    const subAgents: SubAgentDTO[] = [];
    for (const w of targets) {
      const res = await this.lifecycleService.controlSubAgent({
        subAgentId: w.id,
        action: "resume",
      });
      resumedWorkerIds.push(w.id);
      subAgents.push(res.subAgent);
    }
    return {
      resumedCount: resumedWorkerIds.length,
      resumedWorkerIds,
      subAgents,
    };
  }

  private broadcastModelCooldowns(): void {
    this.journal.broadcast({
      seqId: 0,
      transient: true,
      ts: Date.now(),
      type: "orchestration.cooldownUpdated",
      payload: {
        cooldowns: this.featureFlags.v2Orchestration ? this.modelCooldownLedger.listActive() : [],
      },
    });
  }

  private scheduleIdleMemoryTrim(): void {
    if (!this.started || !this.startBackgroundTimers) return;
    if (this.idleTrimTimer) {
      clearTimeout(this.idleTrimTimer);
    }
    this.idleTrimTimer = setTimeout(() => {
      this.idleTrimTimer = null;
      if (
        !this.started ||
        this.commandBus.isAnnaActive() ||
        this.commandBus.listActiveSubAgentIds().length > 0
      ) {
        return;
      }
      this.repos.messages.stripLegacyMetaTraceBatch(200);
      this.sqlite.checkpointTruncate();
      this.sqlite.incrementalVacuum(200);
      this.sqlite.shrinkMemory();
      trimDaemonMemory();
    }, 60_000);
    this.idleTrimTimer.unref?.();
  }

  public async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    if (this.disposeWaveJournalBridge) {
      this.disposeWaveJournalBridge();
      this.disposeWaveJournalBridge = null;
    }
    this.eventLoopLagRing.stop();
    if (this.bootBackfillTimer) {
      clearTimeout(this.bootBackfillTimer);
      this.bootBackfillTimer = null;
    }
    if (this.bootTrimTimer) {
      clearTimeout(this.bootTrimTimer);
      this.bootTrimTimer = null;
    }
    if (this.idleTrimTimer) {
      clearTimeout(this.idleTrimTimer);
      this.idleTrimTimer = null;
    }
    if (this.releaseArchiveTimer) {
      clearInterval(this.releaseArchiveTimer);
      this.releaseArchiveTimer = null;
    }
    // Advertise "stopping" first (health 503) and drop our discovery file (only if still ours) so
    // clients stop dialling a dying instance and a restarting successor waits for our release.
    this.gateway.setStopping(true);
    this.mcpGateway.setStopping(true);
    if (this.writeDiscoveryFile) {
      removeDiscoveryFileIfOwned(this.paths.daemonJsonPath);
    }
    this.gcReaper.stop();
    this.stallDetector.stop();
    this.startupRecovery.stop();
    this.networkRecovery.stop();
    this.schedulerService.stop();
    this.eventLoopLagRing.stop();
    this.updateService.stop();
    await this.updateService.waitInFlight();
    this.cliUpdateService.stop();
    this.themeService.stop();
    this.skillsService.dispose();
    this.disposeTraceTurnEnded?.();
    this.disposeTraceTurnEnded = null;
    this.disposeCommandBusTurnCleared?.();
    this.disposeCommandBusTurnCleared = null;
    this.hookService.stopListening();
    this.coalescer.flushNow();
    this.coalescer.clearAllStreams();
    this.decisionGate.cancelAllWaiters();
    this.diffService.stopAll();
    this.ptyHub.closeAll();
    // Pending chat queues and recovery ledger stay persisted; no queued turn may start while we shut down.
    this.commandBus.beginShutdown();
    await this.commandBus.abortAllTurns({ forShutdown: true });
    this.pluginAgentService.abortAll();
    await this.sideThreadService.closeAll();
    this.visualReviewService.closeAll();
    // Warm ACP agents (session pool): graceful close + JobObject reap before the global kill sweep.
    await this.driverFactory.shutdown();
    await this.processRegistry.killAll();
    await this.releaseService.waitForAllBackgroundScriptReleases();
    this.disposeTierListener?.();
    this.disposeTierListener = null;
    this.remotePeerManager.stop();
    this.relayBridge.stop();
    this.gateway.stop();
    this.traceService.flushPendingItems();
    this.sqlite.checkpointTruncate();
    this.sqlite.close();
  }

  /**
   * Ordered 2-tier full shutdown (`bound CLI -> annad -> ANNA.exe`) via `system.shutdownAll`:
   * 1. Checks running Workers; requires `confirmInterruptRunning: true` if any are active.
   * 2. Marks `/health` & `/mcp` 503, freezes new dispatch, atomically settles running Workers
   *    into `waiting` (+ `interruptedAt` + checklist + `task_cards` mirror).
   * 3. Gracefully stops all bound CLI turns, ACP pools, PTYs, and Win32 JobObject process trees
   *    in parallel (bounded 3.5s hard timeout).
   * 4. Checkpoints SQLite WAL, schedules `stop()` + process exit ~40ms after returning RPC result.
   */
  public async requestShutdownAll(opts?: {
    confirmInterruptRunning?: boolean;
  }): Promise<SystemShutdownAllResult> {
    const { runningWorkers } = this.collectRunningAndInterruptedWorkers();
    const confirmInterrupt = Boolean(opts?.confirmInterruptRunning);

    if (runningWorkers.length > 0 && !confirmInterrupt && !this.shutdownAllInFlight) {
      return {
        ok: false,
        status: "confirmation_required",
        stoppedCliCount: 0,
        settledWorkerIds: [],
        runningWorkersCount: runningWorkers.length,
        runningWorkers,
      };
    }

    if (this.shutdownAllInFlight) {
      return {
        ok: true,
        status: "shutting_down",
        stoppedCliCount: 0,
        settledWorkerIds: runningWorkers.map((w) => w.id),
        runningWorkersCount: runningWorkers.length,
        runningWorkers,
      };
    }
    this.shutdownAllInFlight = true;

    this.gateway.setStopping(true);
    this.mcpGateway.setStopping(true);
    this.startupRecovery.stop();
    this.stallDetector.stop();
    this.networkRecovery.stop();
    this.schedulerService.stop();
    this.eventLoopLagRing.stop();
    this.commandBus.beginShutdown();

    const now = Date.now();
    const settledWorkerIds: string[] = [];
    const settledAgentsToBroadcast: Array<{
      projectId: string;
      subAgent: SubAgentDTO;
    }> = [];

    // Atomic SQLite settlement of all running Workers + ANNA status + running turns
    this.sqlite.transaction(() => {
      for (const w of runningWorkers) {
        const cur = this.repos.subAgents.getById(w.id);
        if (!cur) continue;
        const convKey = conversationKeyFor("sub_agent", w.projectId, w.id);
        const rec = this.repos.recovery.getByConversationKey(convKey);
        const prompt =
          rec?.originalPrompt?.trim() || cur.taskSpecMd?.trim() || cur.taskTitle || "";
        const settledCl = settleRunningChecklistOnWorkerExit(cur.checklist ?? [], "waiting");
        const updated = this.repos.subAgents.update(w.id, {
          status: "waiting",
          interruptedAt: now,
          interruptedPrompt: prompt,
          pid: null,
          ...(settledCl.changed ? { checklist: settledCl.items } : {}),
        });
        if (updated) {
          settledWorkerIds.push(updated.id);
          settledAgentsToBroadcast.push({ projectId: w.projectId, subAgent: updated });
        }
      }
      this.sqlite.db
        .query("UPDATE system_state SET anna_status = 'idle', updated_at = ? WHERE id = 'singleton'")
        .run(now);
      this.sqlite.db
        .query(
          `UPDATE agent_turns
           SET status = 'aborted', ended_at = COALESCE(ended_at, ?),
               duration_ms = COALESCE(duration_ms, MAX(0, ? - started_at))
           WHERE status = 'running'`,
        )
        .run(now, now);
    });

    for (const item of settledAgentsToBroadcast) {
      this.journal.append({
        type: "subagent.updated",
        projectId: item.projectId,
        subAgentId: item.subAgent.id,
        payload: { subAgent: item.subAgent },
      });
      const proj = this.repos.projects.getById(item.projectId);
      if (proj) {
        this.taskCardService.onWorkerStatusMirror({
          project: proj,
          subAgent: item.subAgent,
          status: "waiting",
        });
      }
    }

    // Parallel bottom-up teardown of all bound CLI turns, ACP pools, PTYs, and ProcessTreeRegistry (3.5s hard cap)
    const stoppedCliCount = this.processRegistry.countActiveProcesses();
    await Promise.race([
      Promise.all([
        this.commandBus.abortAllTurns({ forShutdown: true }),
        Promise.resolve(this.pluginAgentService.abortAll()),
        this.sideThreadService.closeAll(),
        Promise.resolve(this.visualReviewService.closeAll()),
        this.driverFactory.shutdown(),
        Promise.resolve(this.ptyHub.closeAll()),
        this.processRegistry.killAll(),
      ]),
      new Promise<void>((r) => setTimeout(r, 3500)),
    ]);

    this.sqlite.checkpointTruncate();

    // Flush RPC response first, then tear down HTTP/WS, SQLite, daemon.json & lock
    setTimeout(() => {
      if (this.onShutdownAllHook) {
        void Promise.resolve(this.onShutdownAllHook()).catch(() => {});
        return;
      }
      void this.stop().finally(() => {
        if (this.writeDiscoveryFile) {
          process.exit(0);
        }
      });
    }, 40);

    return {
      ok: true,
      status: "shutting_down",
      stoppedCliCount,
      settledWorkerIds,
      runningWorkersCount: runningWorkers.length,
      runningWorkers,
    };
  }

  private buildRpcHandlers(): RpcHandlerTable {
    return {
      // 1-4: system.*
      "system.hello": async (params, ctx) => {
        const currentSeqId = this.journal.getLatestSeqId();
        // The journal survives restarts, but non-journaled state (accounts, CLI supply, quotas…) does
        // not replay: only a client that last talked to THIS daemon boot may take the delta path.
        const sameInstance = params.lastInstanceId === this.instanceId;
        if (sameInstance && this.journal.canReplayFrom(params.lastSeqId)) {
          const missedEvents = this.journal.getEventsSince(params.lastSeqId);
          const activeStreams = this.coalescer.getActiveStreams();
          return {
            daemonVersion: this.version,
            pid: process.pid,
            port: this.gateway.port,
            instanceId: this.instanceId,
            osPlatform: hostOsPlatform(),
            osRelease: hostOsRelease(),
            osArch: hostOsArch(),
            currentSeqId,
            syncMode: "delta_replay",
            missedEvents,
            ...(activeStreams.length > 0 ? { activeStreams } : {}),
          };
        }
        // Zero-CLI-blocking `system.hello`: fire cold-boot CLI account & supply probes in background
        // (late results arrive live via `cli.accountUpdated`) so initial handshake responds immediately.
        void this.cliAccountService.ensureInitialProbed().catch(() => {});
        if (this.startBackgroundTimers && !this.cliRegistry.getCached()) {
          void this.cliRegistry.list(false).catch(() => {});
        }
        const fullSnapshot = await this.annaService.buildWorkspaceSnapshot();
        // Mobile / relay remotes get a slim snapshot: the full one (~2 MB) exceeds the relay's 1 MiB frame cap.
        const snapshot = shouldSlimHelloSnapshot({ clientName: params.clientName, clientId: ctx?.clientId })
          ? slimWorkspaceSnapshotForMobile(fullSnapshot)
          : fullSnapshot;
        return {
          daemonVersion: this.version,
          pid: process.pid,
          port: this.gateway.port,
          instanceId: this.instanceId,
          osPlatform: hostOsPlatform(),
          osRelease: hostOsRelease(),
          osArch: hostOsArch(),
          currentSeqId,
          syncMode: "full_snapshot",
          snapshot,
        };
      },

      "system.status": () => this.getDetailedSystemStatus(),

      "system.hotRestart": async (params) =>
        this.requestHotRestart({ confirmInterruptRunning: Boolean(params.confirmInterruptRunning) }),

      "system.shutdownAll": async (params) =>
        this.requestShutdownAll({ confirmInterruptRunning: Boolean(params.confirmInterruptRunning) }),

      "system.resumeInterruptedWorkers": async (params) =>
        this.resumeInterruptedWorkers({ subAgentIds: params.subAgentIds }),

      "system.toggleBreaker": async (params) => {
        const res = await this.breaker.toggle(params.active);
        // Queues paused by the breaker resume draining once it is released.
        if (!res.breakerActive) this.commandBus.resumeQueues();
        return res;
      },

      "system.setTheme": (params) => {
        const st = this.repos.settings.setTheme(params.theme);
        return { theme: st.theme };
      },

      "system.updateStatus": (params) => this.updateService.checkStatus(Boolean(params.force)),

      "system.triggerUpdate": (params) =>
        this.updateService.triggerUpdate({
          mode: params?.mode,
          applyMode: params?.applyMode,
        }),

      "system.cancelQueuedUpdate": () => {
        const cancelled = this.updateService.cancelQueuedUpdate();
        return {
          cancelled,
          queuedUntilIdle: this.updateService.isQueuedUntilIdle(),
        };
      },

      // 5-6: cli.*
      "cli.list": async (params) => {
        const drivers = await this.cliRegistry.list(Boolean(params.forceRefresh));
        const st = this.repos.settings.get();
        return {
          defaultCli: st.defaultCliDriver,
          annaCli: st.annaCliDriver,
          drivers,
        };
      },

      "cli.probe": async (params) => {
        const drivers = await this.cliRegistry.list(Boolean(params.force));
        if (autoBindInitialDefaultsFromSupply(this.repos, drivers)) {
          const updated = this.repos.settings.getFullSettings();
          this.journal.append({ type: "settings.updated", payload: { settings: updated } });
        }
        const st = this.repos.settings.get();
        return {
          defaultCli: st.defaultCliDriver,
          annaCli: st.annaCliDriver,
          drivers: params.driver ? drivers.filter((d) => d.id === params.driver) : drivers,
        };
      },

      "cli.usage": async (params) => {
        return this.cliUsageService.getUsage({
          driver: params.driver,
          force: Boolean(params.force),
        });
      },

      "cli.checkUpdates": async (params) => {
        const updates = await this.cliUpdateService.checkUpdates({
          cli: params.cli,
          force: Boolean(params.force),
        });
        return { updates };
      },

      "cli.update": async (params) => {
        return this.cliUpdateService.requestUpdate(params.cli);
      },

      "cli.install": async (params) => {
        return this.cliInstallService.install(params.cli);
      },

      "provider.installCli": async (params) => {
        return this.cliInstallService.install(params.cli);
      },

      "cli.setDefault": (params) => {
        if (params.scope === "global_default") {
          this.repos.settings.setDefaultCliDriver(params.cli);
        } else if (params.scope === "anna") {
          const curSettings = this.repos.settings.getFullSettings();
          assertCliProviderEnabled(params.cli, curSettings.providerConfigs);
          const validatedChoice = params.modelId?.trim()
            ? validateModelInCatalog(
                params.cli,
                params.modelId,
                params.thinking,
                this.resolveKnownModelsForCliSync(params.cli, curSettings.modelCatalog),
              )
            : {};
          this.repos.settings.setAnnaCliDriver(params.cli);
          const annaPatch: Record<string, unknown> = { cli: params.cli };
          if (validatedChoice.modelId ?? params.modelId) {
            annaPatch.modelId = validatedChoice.modelId ?? params.modelId;
          }
          if (validatedChoice.thinking ?? params.thinking) {
            annaPatch.thinking = validatedChoice.thinking ?? params.thinking;
          }
          if (params.contextWindow ?? params.context) {
            annaPatch.contextWindow = params.contextWindow ?? params.context;
          }
          if (params.fastMode !== undefined || params.fast !== undefined) {
            annaPatch.fastMode = params.fastMode ?? params.fast;
          }
          const updatedSettings = this.repos.settings.updateFullSettings({
            annaCliDriver: params.cli,
            annaBotSettings: annaPatch,
          });
          this.journal.append({ type: "settings.updated", payload: { settings: updatedSettings } });
        } else if (params.scope === "provider") {
          const p = (params.patch ?? {}) as Record<string, unknown>;
          const updatedSettings = this.repos.settings.updateFullSettings({
            providerConfigs: {
              [params.cli]: {
                ...(typeof p.enabled === "boolean" ? { enabled: p.enabled } : {}),
                ...(typeof p.extraArgs === "string" ? { extraArgs: p.extraArgs } : {}),
                ...(typeof p.defaultModelId === "string" ? { defaultModelId: p.defaultModelId } : {}),
                ...(typeof p.defaultThinking === "string" ? { defaultThinking: p.defaultThinking as "off" | "low" | "medium" | "high" | "extra" } : {}),
                ...(typeof p.defaultContext === "string" ? { defaultContext: p.defaultContext as "200k" | "1m" } : {}),
                ...(typeof p.defaultFast === "boolean" ? { defaultFast: p.defaultFast } : {}),
              },
            },
          });
          this.journal.append({ type: "settings.updated", payload: { settings: updatedSettings } });
        } else {
          if (!params.projectId) {
            throw new AnnaRpcError(
              "INVALID_PARAMS",
              "projectId is required when scope='project'",
              JSON_RPC_ERRORS.INVALID_PARAMS,
            );
          }
          const cur = this.repos.projects.getById(params.projectId);
          this.projectService.updateProject({
            projectId: params.projectId,
            orchestratorCli: params.cli,
            modelConfig: {
              ...(cur?.modelConfig ?? {}),
              cli: params.cli,
              provider: params.cli,
              ...(params.modelId ? { modelId: params.modelId, model: params.modelId } : {}),
              ...(params.thinking ? { thinking: params.thinking } : {}),
              ...(params.context ?? params.contextWindow
                ? {
                    context: params.context ?? params.contextWindow,
                    contextWindow: params.contextWindow ?? params.context,
                  }
                : {}),
              ...(params.fast !== undefined || params.fastMode !== undefined
                ? {
                    fast: params.fast ?? params.fastMode,
                    fastMode: params.fastMode ?? params.fast,
                  }
                : {}),
            },
          });
        }
        return { updated: true, scope: params.scope, cli: params.cli };
      },

      // 7-11: project.*
      "project.list": (params) => ({
        projects: this.projectService.listProjects(Boolean(params.includeArchived)),
      }),

      "project.get": (params) => ({
        project: this.projectService.getProject(params.projectId),
      }),

      "project.create": async (params) => ({
        project: await this.projectService.createProject(params),
      }),

      "project.update": (params, ctx) => {
        // P0-06 / R2-P1-10: Modifying shell lifecycle hooks, rootPath, or releaseProfiles is local_owner-only!
        if (
          (params.setupHookCmd !== undefined ||
            params.teardownHookCmd !== undefined ||
            params.verifyCmd !== undefined ||
            params.rootPath !== undefined ||
            params.releaseProfiles !== undefined) &&
          ctx.principal?.role !== "local_owner"
        ) {
          throw new AnnaRpcError(
            "FORBIDDEN",
            "Modifying project shell hooks, rootPath, or releaseProfiles is restricted to local_owner",
            JSON_RPC_ERRORS.FORBIDDEN,
          );
        }
        // C-122: Binding/unbinding project team or modifying enabledRoles on a team-bound project is restricted to human admins!
        const existingForTeamCheck =
          params.activeTeamId !== undefined || params.enabledRoles !== undefined
            ? this.repos.projects.getById(params.projectId)
            : null;
        if (
          (params.activeTeamId !== undefined ||
            (existingForTeamCheck?.activeTeamId && params.enabledRoles !== undefined)) &&
          ctx.principal?.role !== "local_owner" &&
          ctx.principal?.role !== "remote_admin"
        ) {
          throw new AnnaRpcError(
            "FORBIDDEN",
            "Modifying project team assignment or team member whitelist is restricted to human admins (local_owner / remote_admin)",
            JSON_RPC_ERRORS.FORBIDDEN,
          );
        }
        // R2-P0-01: Validate logoPath extension, magic bytes, %ANNA_HOME% realpath isolation, and caller scope!
        let validatedLogoPath = params.logoPath;
        if (typeof params.logoPath === "string" && params.logoPath.trim().length > 0) {
          const existing = this.repos.projects.getById(params.projectId);
          if (!existing) {
            throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
          }
          const check = validateProjectLogoPath({
            logoPath: params.logoPath,
            projectRootPath: existing.rootPath,
            annaHome: this.paths.annaHome,
            uploadsDir: this.paths.uploadsDir,
            callerIsLocalOwner: ctx.principal?.role === "local_owner",
          });
          if (!check.ok) {
            throw new AnnaRpcError(
              "FORBIDDEN",
              `Invalid logoPath: ${check.reason}`,
              JSON_RPC_ERRORS.FORBIDDEN,
            );
          }
          validatedLogoPath = check.realPath;
        }
        return {
          project: this.projectService.updateProject({
            ...params,
            ...(params.logoPath !== undefined ? { logoPath: validatedLogoPath } : {}),
          }),
        };
      },

      "project.reorder": (params) => {
        const normalizedItems = params.items.map((item) => {
          if (item.groupId === undefined) return item;
          const gid = item.groupId && item.groupId.trim() ? item.groupId.trim() : null;
          const validGid = gid && this.repos.botGroups.getById(gid) ? gid : null;
          return { ...item, groupId: validGid };
        });
        const updated = this.repos.projects.reorder(normalizedItems);
        const summaries = updated.map((rec) => this.projectService.toProjectSummary(rec));
        for (const summary of summaries) {
          this.journal.append({
            type: "project.updated",
            projectId: summary.id,
            payload: { project: summary },
          });
        }
        return { projects: summaries };
      },

      "project.archive": async (params) => {
        if (params.projectId === "anna") {
          throw new AnnaRpcError("CONFLICT", "Global ANNA cannot be archived", JSON_RPC_ERRORS.CONFLICT);
        }
        const project = this.repos.projects.getById(params.projectId);
        if (!project) {
          throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        this.commandBus.cleanupLegacyProjectChannel(project.id);
        const agents = this.repos.subAgents.list({ projectId: project.id });
        for (const sa of agents) {
          if (!sa.merged && !["discarded", "archived"].includes(sa.status)) {
            await this.lifecycleService.discardSubAgent({
              subAgentId: sa.id,
              deleteBranch: false,
              reason: "project_archived",
            });
          }
        }
        this.sqlite.transaction(() => {
          this.repos.projects.update(project.id, { status: "archived" });
          this.journal.append({
            type: "project.archived",
            projectId: project.id,
            payload: { projectId: project.id },
          });
        });
        return { archived: true };
      },

      "project.restore": (params) => ({
        restored: true,
        project: this.projectService.restoreProject(params.projectId),
      }),

      "project.delete": (params) => this.projectService.deleteProject(params.projectId),

      // 12-14: chat.*
      "chat.send": (params, ctx) =>
        this.commandBus.sendChat({
          ...params,
          ...(params.sidechatContext
            ? { sidechatContext: clampSidechatContext(params.sidechatContext) }
            : {}),
          principal: ctx.principal,
        }),
      "chat.newSession": (params) => this.commandBus.resetSession(params),
      "chat.resetSession": (params) => this.commandBus.resetSession(params),
      "chat.queue.list": () => this.commandBus.listChatQueues(),
      "chat.queue.cancel": (params) => this.commandBus.cancelQueued(params.queueId),
      "chat.queue.promote": (params) => this.commandBus.promoteQueued(params.queueId),
      "chat.queue.update": (params) => this.commandBus.updateQueued(params),

      "chat.history": (params, ctx) => {
        const res = this.repos.messages.listHistory(params);
        // P0-04: Never embed host master authToken in previewUrl returned to non-local clients!
        const urlCtx =
          ctx.principal?.role === "local_owner"
            ? { httpUrl: this.gateway.httpUrl, authToken: this.authToken }
            : undefined;
        return {
          ...res,
          messages: res.messages.map((m) =>
            stripSnapshotMessageTrace(hydrateMessageAttachments(m, this.paths.uploadsDir, urlCtx)),
          ),
        };
      },

      "chat.abort": (params) => this.commandBus.abortChannel(params),
      "chat.switchCli": (params, ctx) =>
        this.commandBus.switchSessionCli({
          ...params,
          principal: ctx.principal,
        }),

      // 15-20: subagent.*
      "subagent.list": (params) => ({
        subAgents: this.repos.subAgents.list(params),
      }),

      "subagent.spawn": async (params) => ({
        subAgent: await this.lifecycleService.spawnSubAgent(params),
      }),

      "subagent.rollbackDirect": async (params) =>
        await this.lifecycleService.rollbackDirectSubAgent(params.subAgentId),

      "subagent.fork": async (params) => ({
        subAgent: await this.lifecycleService.forkSubAgent(params),
      }),

      "subagent.retry": async (params) => ({
        subAgent: await this.lifecycleService.retrySubAgent(params),
      }),

      "subagent.discard": (params) => this.lifecycleService.discardSubAgent(params),

      "subagent.control": (params) => this.lifecycleService.controlSubAgent(params),

      // 21-25: arena.*
      "arena.list": (params) => ({
        arenas: this.arenaService.listArenas(params.projectId, params.status),
      }),

      "arena.fanout": (params) =>
        this.arenaService.fanout({
          ...params,
          specMd: params.specMd.trim() || params.title,
        }),

      "arena.compare": (params) => this.arenaService.compare(params.arenaId),

      "arena.pickWinner": (params) => this.arenaService.pickWinner(params),

      "arena.cancel": (params) => this.arenaService.cancel(params.arenaId),

      // 26-27: decision.*
      "decision.listPending": (params) => ({
        cards: this.repos.decisions.listPending(params.projectId),
      }),

      "decision.resolve": (params, ctx) =>
        this.decisionGate.resolveDecision({
          ...params,
          callerRole: ctx.principal?.role,
        }),

      // 30-34: worktree.*
      "worktree.diff": async (params) => {
        const { diffHash: _h, ...dto } = await this.diffService.computeDiff(
          params.subAgentId,
          params.contextLines ?? 3,
          params.commitSha,
          params.mode ?? "base",
        );
        return dto;
      },

      "worktree.annotateLine": (params) => this.lifecycleService.annotateLine(params),

      "worktree.merge": async (params) => {
        const res = await this.mergePipeline.executeMerge(params.subAgentId, {
          keepWarm: params.keepWarm,
          postMerge: params.postMerge,
          skipVerify: params.skipVerify,
          commitMessage: params.commitMessage,
        });
        if (res.merged && res.keptWarm) {
          const latest = this.repos.subAgents.getById(params.subAgentId);
          if (latest && latest.status === "waiting" && latest.archivedAt == null) {
            await this.lifecycleService.pruneExcessWarmSlots(
              latest.projectId,
              latest.id,
              latest.roleId ?? null,
            );
          }
        }
        return res;
      },

      "worktree.openIde": (params) => {
        const sa = this.repos.subAgents.getById(params.subAgentId);
        if (!sa) {
          throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${params.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        return launchWorktreeInIde({
          worktreePath: sa.worktreePath,
          filePath: params.filePath,
          line: params.line,
        });
      },

      "worktree.inspectFence": (params) => this.diffService.inspectProjectFence(params.projectId),

      // 35-40: terminal.*
      "terminal.attach": (params, ctx) =>
        this.ptyHub.attach(ctx.clientId, params.subAgentId, params.cols, params.rows),

      "terminal.detach": (params, ctx) => this.ptyHub.detach(ctx.clientId, params.subAgentId),

      "terminal.resize": (params) => this.ptyHub.resize(params.subAgentId, params.cols, params.rows),

      "terminal.input": (params) => {
        const ok = this.ptyHub.writeInput(params.subAgentId, params.data);
        if (!ok) {
          throw new AnnaRpcError(
            "TAKEOVER_REQUIRED",
            "Terminal stdin is locked until HUMAN_TAKEOVER is enabled via terminal.takeover",
            JSON_RPC_ERRORS.TAKEOVER_REQUIRED,
          );
        }
        return { ok: true };
      },

      "terminal.takeover": (params, ctx) =>
        this.ptyHub.takeover(params.subAgentId, params.cols ?? 120, params.rows ?? 32, ctx.clientId),

      "terminal.release": (params) => this.ptyHub.release(params.subAgentId),

      // 41-48: memory.*
      "memory.getGlobal": () => ({
        version: this.repos.settings.get().globalMemoryVersion,
        items: this.repos.memory.listGlobalActive(),
        recentProjectDecisions: this.repos.memory.listRecentDecisionsAcrossProjects(20),
      }),

      "memory.addGlobal": (params, ctx) => {
        const strictGuard = this.repos.settings.getFullSettings().strictMemoryInjectionGuard !== false;
        let safeContent: string;
        if (!strictGuard && ctx.principal?.role === "local_owner") {
          const scan = scanGlobalMemoryContent(params.content);
          if (!scan.safe) {
            console.warn(
              `[Security] strictMemoryInjectionGuard=false: local_owner added global memory with flagged patterns (${scan.threatCodes.join(",")})`,
            );
          }
          safeContent = scan.sanitized;
        } else {
          safeContent = assertSafeGlobalMemoryContent(params.content);
        }
        return this.sqlite.transaction(() => {
          const version = this.repos.settings.incrementGlobalMemoryVersion();
          const item = this.repos.memory.addGlobal({
            versionAdded: version,
            category: params.category,
            content: safeContent,
            source: "founder",
          });
          if (this.featureFlags.v2Memory) {
            this.memoryV2Service.syncLegacyGlobalMemoryUpsert(item);
          }
          this.journal.append({
            type: "memory.globalUpdated",
            payload: { version, item },
          });
          return { version, item };
        });
      },

      "memory.updateGlobal": (params, ctx) => {
        const strictGuard = this.repos.settings.getFullSettings().strictMemoryInjectionGuard !== false;
        let safeContent: string;
        if (!strictGuard && ctx.principal?.role === "local_owner") {
          const scan = scanGlobalMemoryContent(params.content);
          if (!scan.safe) {
            console.warn(
              `[Security] strictMemoryInjectionGuard=false: local_owner updated global memory with flagged patterns (${scan.threatCodes.join(",")})`,
            );
          }
          safeContent = scan.sanitized;
        } else {
          safeContent = assertSafeGlobalMemoryContent(params.content);
        }
        return this.sqlite.transaction(() => {
          const item = this.repos.memory.updateGlobal({ ...params, content: safeContent });
          if (!item) {
            throw new AnnaRpcError("NOT_FOUND", `Global memory item not found: ${params.id}`, JSON_RPC_ERRORS.NOT_FOUND);
          }
          if (this.featureFlags.v2Memory) {
            this.memoryV2Service.syncLegacyGlobalMemoryUpsert(item);
          }
          const version = this.repos.settings.incrementGlobalMemoryVersion();
          this.journal.append({
            type: "memory.globalUpdated",
            payload: { version, item },
          });
          return { version, item };
        });
      },

      "memory.deleteGlobal": (params) =>
        this.sqlite.transaction(() => {
          const ok = this.repos.memory.deactivateGlobal(params.id);
          if (!ok) {
            throw new AnnaRpcError("NOT_FOUND", `Global memory item not found: ${params.id}`, JSON_RPC_ERRORS.NOT_FOUND);
          }
          if (this.featureFlags.v2Memory) {
            this.memoryV2Service.syncLegacyGlobalMemoryDeactivate(params.id);
          }
          const version = this.repos.settings.incrementGlobalMemoryVersion();
          this.journal.append({
            type: "memory.globalUpdated",
            payload: { version, deletedId: params.id },
          });
          return { version };
        }),

      "memory.searchGlobal": (params) => {
        const items = this.repos.memory.searchGlobal({
          query: params.query,
          category: params.category,
          includeInactive: params.includeInactive,
          limit: params.limit,
        });
        return {
          query: params.query,
          total: items.length,
          items,
        };
      },

      "memory.getProject": (params) => this.projectService.getProjectMemoryPanel(params.projectId),

      "memory.addProject": (params) =>
        this.sqlite.transaction(() => {
          if (!this.repos.projects.getById(params.projectId)) {
            throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
          }
          const version = this.repos.projects.incrementMemoryVersion(params.projectId);
          const item = this.repos.memory.addProject({
            projectId: params.projectId,
            versionAdded: version,
            category: params.category,
            title: params.title ?? null,
            content: params.content,
            decidedBy: "Founder",
          });
          this.journal.append({
            type: "memory.projectUpdated",
            projectId: params.projectId,
            payload: { projectId: params.projectId, version, item },
          });
          return { version, item };
        }),

      "memory.updateProject": (params) =>
        this.sqlite.transaction(() => {
          const item = this.repos.memory.updateProject(params);
          if (!item) {
            throw new AnnaRpcError("NOT_FOUND", `Project memory item not found: ${params.id}`, JSON_RPC_ERRORS.NOT_FOUND);
          }
          const version = this.repos.projects.incrementMemoryVersion(params.projectId);
          this.journal.append({
            type: "memory.projectUpdated",
            projectId: params.projectId,
            payload: { projectId: params.projectId, version, item },
          });
          return { version, item };
        }),

      "memory.deleteProject": (params) =>
        this.sqlite.transaction(() => {
          const ok = this.repos.memory.deactivateProject(params.projectId, params.id);
          if (!ok) {
            throw new AnnaRpcError("NOT_FOUND", `Project memory item not found: ${params.id}`, JSON_RPC_ERRORS.NOT_FOUND);
          }
          const version = this.repos.projects.incrementMemoryVersion(params.projectId);
          this.journal.append({
            type: "memory.projectUpdated",
            projectId: params.projectId,
            payload: { projectId: params.projectId, version, deletedId: params.id },
          });
          return { version };
        }),

      // ---- Memory V2 (L0–L3 Four-Layer Tree + 0-LLM Consolidate) ----
      "memory.v2List": (params) => {
        if (!this.featureFlags.v2Memory) {
          return {
            nodes: [],
            total: 0,
            l0Count: 0,
            l0Max: MEMORY_L0_MAX_ITEMS,
            v2Enabled: false,
          };
        }
        const res = this.memoryV2Service.list({ kind: "anna" }, {
          scope: params.scope,
          layer: params.layer,
          domain: params.domain,
          projectId: params.projectId,
          includeInactive: params.includeInactive,
          limit: params.limit,
        });
        return {
          ...res,
          l0Count: this.repos.memoryV2.countActiveL0(),
          l0Max: MEMORY_L0_MAX_ITEMS,
          v2Enabled: true,
        };
      },

      "memory.v2Recall": (params) => {
        if (!this.featureFlags.v2Memory) {
          return { hits: [], query: params.query, total: 0 };
        }
        return this.memoryV2Service.recall({ kind: "anna" }, {
          query: params.query,
          scope: params.scope,
          layer: params.layer,
          domain: params.domain,
          topK: params.topK,
          includeInactive: params.includeInactive,
        });
      },

      "memory.v2Store": (params, ctx) => {
        if (!this.featureFlags.v2Memory) {
          throw new AnnaRpcError("FORBIDDEN", "Memory V2 is disabled (v2Memory=false).", JSON_RPC_ERRORS.FORBIDDEN);
        }
        const strictGuard = this.repos.settings.getFullSettings().strictMemoryInjectionGuard !== false;
        const allowUnguardedLocal = !strictGuard && ctx.principal?.role === "local_owner";
        let storeContent = params.content;
        let storeTitle = params.title;
        let storeSummary = params.summary;
        if (allowUnguardedLocal) {
          const contentScan = scanGlobalMemoryContent(params.content);
          if (!contentScan.safe) {
            console.warn(
              `[Security] strictMemoryInjectionGuard=false: local_owner stored Memory V2 node with flagged patterns (${contentScan.threatCodes.join(",")})`,
            );
          }
          storeContent = contentScan.sanitized;
          if (typeof storeTitle === "string" && storeTitle.trim()) {
            storeTitle = scanGlobalMemoryContent(storeTitle).sanitized;
          }
          if (typeof storeSummary === "string" && storeSummary.trim()) {
            storeSummary = scanGlobalMemoryContent(storeSummary).sanitized;
          }
        }
        const layer = params.layer ?? "l1";
        const project = params.projectId ? this.repos.projects.getById(params.projectId) : null;
        const resolvedUri =
          params.uri?.trim() ||
          buildMemoryNodeUri({
            layer,
            domain: params.domain ?? "general",
            projectSlug: project?.slug ?? params.projectId ?? "default",
            poolKind: params.poolKind ?? "learnings",
            slug: storeTitle?.trim() || `mem-${Date.now().toString(36)}`,
          });
        const res = this.memoryV2Service.store(
          { kind: "anna" },
          {
            uri: resolvedUri,
            content: storeContent,
            title: storeTitle,
            summary: storeSummary,
            category: params.category,
            domain: params.domain ?? undefined,
            projectId: layer === "l2" ? (params.projectId ?? null) : null,
            tags: params.tags,
            ttlSeconds: params.ttlSeconds,
            expiresAt: params.expiresAt,
            supersedesUri: params.supersedesUri,
            skipSecurityScan: allowUnguardedLocal,
          },
        );
        const l0Count = this.repos.memoryV2.countActiveL0();
        this.journal.append({
          type: "memory.v2Updated",
          payload: { action: "store", node: res.node, l0Count },
        });
        return { ...res, l0Count, l0Max: MEMORY_L0_MAX_ITEMS };
      },

      "memory.v2Update": (params, ctx) => {
        if (!this.featureFlags.v2Memory) {
          throw new AnnaRpcError("FORBIDDEN", "Memory V2 is disabled (v2Memory=false).", JSON_RPC_ERRORS.FORBIDDEN);
        }
        const existing = this.repos.memoryV2.getById(params.id);
        if (!existing) {
          throw new AnnaRpcError("NOT_FOUND", `Memory node not found: ${params.id}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const strictGuard = this.repos.settings.getFullSettings().strictMemoryInjectionGuard !== false;
        const allowUnguardedLocal = !strictGuard && ctx.principal?.role === "local_owner";
        let updateContent = params.content;
        let updateTitle = params.title;
        let updateSummary = params.summary;
        if (allowUnguardedLocal) {
          if (typeof updateContent === "string") {
            const contentScan = scanGlobalMemoryContent(updateContent);
            if (!contentScan.safe) {
              console.warn(
                `[Security] strictMemoryInjectionGuard=false: local_owner updated Memory V2 node (${params.id}) with flagged patterns (${contentScan.threatCodes.join(",")})`,
              );
            }
            updateContent = contentScan.sanitized;
          }
          if (typeof updateTitle === "string" && updateTitle.trim()) {
            updateTitle = scanGlobalMemoryContent(updateTitle).sanitized;
          }
          if (typeof updateSummary === "string" && updateSummary.trim()) {
            updateSummary = scanGlobalMemoryContent(updateSummary).sanitized;
          }
        }
        let targetUri = params.uri?.trim();
        const targetLayer = params.layer ?? existing.layer;
        if (
          !targetUri &&
          (params.layer !== undefined ||
            params.domain !== undefined ||
            params.projectId !== undefined ||
            params.poolKind !== undefined)
        ) {
          const projectId = params.projectId !== undefined ? params.projectId : existing.projectId;
          const project = projectId ? this.repos.projects.getById(projectId) : null;
          targetUri = buildMemoryNodeUri({
            layer: targetLayer,
            domain: params.domain !== undefined ? params.domain : existing.domain ?? "general",
            projectSlug: project?.slug ?? projectId ?? "default",
            poolKind:
              params.poolKind ??
              (existing.uri.startsWith("brain://pool/bookmarks/") ? "bookmarks" : "learnings"),
            slug: extractMemoryNodeSlug(existing.uri) || existing.id,
            fallbackId: existing.id,
          });
        }
        const res = this.memoryV2Service.updateNode(
          { kind: "anna" },
          {
            id: params.id,
            uri: targetUri,
            title: updateTitle,
            content: updateContent,
            summary: updateSummary,
            category: params.category,
            domain: params.domain,
            projectId: targetLayer === "l2" ? params.projectId : null,
            tags: params.tags,
            skipSecurityScan: allowUnguardedLocal,
          },
        );
        const l0Count = this.repos.memoryV2.countActiveL0();
        this.journal.append({
          type: "memory.v2Updated",
          payload: { action: "update", node: res.node, l0Count },
        });
        return { ...res, l0Count, l0Max: MEMORY_L0_MAX_ITEMS };
      },

      "memory.v2Forget": (params) => {
        if (!this.featureFlags.v2Memory) {
          throw new AnnaRpcError("FORBIDDEN", "Memory V2 is disabled (v2Memory=false).", JSON_RPC_ERRORS.FORBIDDEN);
        }
        const res = this.memoryV2Service.forget({ kind: "anna" }, { id: params.id, uri: params.uri });
        const l0Count = this.repos.memoryV2.countActiveL0();
        if (res.forgotten && res.id) {
          this.journal.append({
            type: "memory.v2Updated",
            payload: { action: "forget", deletedId: res.id, l0Count },
          });
        }
        return { ...res, l0Count, l0Max: MEMORY_L0_MAX_ITEMS };
      },

      "memory.v2Consolidate": (params) => {
        if (!this.featureFlags.v2Memory) {
          throw new AnnaRpcError("FORBIDDEN", "Memory V2 is disabled (v2Memory=false).", JSON_RPC_ERRORS.FORBIDDEN);
        }
        const res = this.memoryV2Service.consolidate({ kind: "anna" }, {
          scope: params.scope,
          dryRun: params.dryRun,
          similarityThreshold: params.similarityThreshold,
        });
        const l0Count = this.repos.memoryV2.countActiveL0();
        if (!res.dryRun) {
          this.journal.append({
            type: "memory.v2Updated",
            payload: { action: "consolidate", l0Count },
          });
        }
        return { ...res, l0Count, l0Max: MEMORY_L0_MAX_ITEMS };
      },

      // ---- Worktree & Local Disk File Tree Read-Only Panel ----
      "worktree.listFiles": (params) =>
        this.fsService.listWorktreeFiles(params.subAgentId, params.relPath),

      "worktree.readFile": (params) =>
        this.fsService.readWorktreeFile(params.subAgentId, params.filePath),

      "fs.listDrives": () => this.fsService.listDrives(),

      "fs.listDir": (params) => this.fsService.listDir(params.path),

      "fs.readFile": (params, ctx) =>
        this.fsService.readFile(params.path, { callerRole: ctx.principal?.role }),

      "fs.openPath": (params) =>
        this.fsService.openPath(params.path, params.mode ?? "reveal", {
          projectId: params.projectId,
          subAgentId: params.subAgentId,
        }),

      "web.resolveLinkTitle": (params) =>
        this.webLinkTitleService.resolve(params.url),

      "scratchpad.list": () => this.scratchpadService.list(),

      "scratchpad.get": (params) => this.scratchpadService.get(params.id),

      "scratchpad.create": (params) => this.scratchpadService.create(params),

      "scratchpad.save": (params) =>
        this.scratchpadService.save({
          id: params.id,
          title: params.title,
          scene: params.scene,
          viewport: params.viewport,
          source: params.source ?? "user",
          ...(params.sourceLabel ? { sourceLabel: params.sourceLabel } : {}),
        }),

      "scratchpad.delete": (params) => this.scratchpadService.delete(params.id),

      "scratchpad.push": (params) => {
        const res = this.scratchpadService.push({
          scene: params.scene,
          source: params.source ?? "user",
          ...(params.sourceLabel ? { sourceLabel: params.sourceLabel } : {}),
        });
        return {
          pushed: res.pushed,
          id: res.id,
          nodeCount: res.nodeCount,
          edgeCount: res.edgeCount,
          pushedAt: res.pushedAt,
        };
      },

      "scratchpad.clear": (params) => this.scratchpadService.clear(params.id),

      "scratchpad.saveExport": (params) =>
        this.scratchpadService.saveManualExport({
          format: params.format,
          filename: params.filename,
          contentBase64: params.contentBase64,
          directory: params.directory,
        }),

      "clipboard.readImage": () =>
        this.customReadClipboardImage
          ? this.customReadClipboardImage()
          : readClipboardImageToPng({
              uploadsDir: this.paths.uploadsDir,
              httpUrl: this.gateway.httpUrl,
              authToken: this.authToken,
            }),

      "attachment.upload": (params, ctx) =>
        this.attachmentTransfer.uploadChunk(params, {
          transport: resolveUploadTransportFromPrincipal(ctx.principal),
        }),
      "attachment.read": (params) => this.attachmentTransfer.readChunk(params),

      // ---- Mobile update: same payload as GET /api/mobile/version + relay-safe bundle chunks ----
      "mobile.getVersion": () => this.gateway.getMobileVersionInfo(),
      "mobile.readWebBundleChunk": (params) => this.gateway.readMobileWebBundleChunk(params),

      // ---- Settings & Character Library ----
      "theme.list": () => this.themeService.getSnapshot(),

      "theme.reload": () =>
        this.themeService.reload({ broadcast: true, forceBroadcast: true }),

      "theme.openDir": () => {
        this.themeService.ensureBuiltinThemesExported();
        const res = this.fsService.openPath(this.paths.themesDir, "open");
        return { opened: res.ok, path: res.path };
      },

      "settings.get": () => ({
        settings: this.repos.settings.getFullSettings(),
      }),

      "settings.update": (params, ctx) => {
        // Modifying Advanced Security Boundary switches is strictly restricted to local_owner
        if (
          (params.allowPrivateEndpointProbe !== undefined ||
            params.strictMemoryInjectionGuard !== undefined ||
            params.allowProxyEnvInAnnaYaml !== undefined) &&
          ctx.principal?.role !== "local_owner"
        ) {
          throw new AnnaRpcError(
            "FORBIDDEN",
            "Modifying Advanced Security Boundary settings is restricted to local_owner",
            JSON_RPC_ERRORS.FORBIDDEN,
          );
        }
        const curSettings = this.repos.settings.getFullSettings();
        const requestedAnnaCli = params.annaBotSettings?.cli ?? params.annaCliDriver;
        if (requestedAnnaCli !== undefined) {
          const curProviderConfigs = curSettings.providerConfigs ?? {};
          const mergedProviderConfigs = params.providerConfigs
            ? {
                ...curProviderConfigs,
                ...Object.fromEntries(
                  Object.entries(params.providerConfigs).map(([k, v]) => [
                    k,
                    { ...(curProviderConfigs[k as CliDriverId] ?? {}), ...v },
                  ]),
                ),
              }
            : curProviderConfigs;
          assertCliProviderEnabled(requestedAnnaCli, mergedProviderConfigs);
        }
        const effectiveAnnaCli = requestedAnnaCli ?? curSettings.annaCliDriver;
        let effectiveParams = params;
        if (params.annaBotSettings?.modelId?.trim()) {
          const knownModels = this.resolveKnownModelsForCliSync(
            effectiveAnnaCli,
            params.modelCatalog ?? curSettings.modelCatalog,
          );
          const validated = validateModelInCatalog(
            effectiveAnnaCli,
            params.annaBotSettings.modelId,
            params.annaBotSettings.thinking,
            knownModels,
          );
          effectiveParams = {
            ...params,
            annaBotSettings: {
              ...params.annaBotSettings,
              ...(validated.modelId ? { modelId: validated.modelId } : {}),
              ...(validated.thinking ? { thinking: validated.thinking } : {}),
            },
          };
        }
        const settings = this.repos.settings.updateFullSettings(effectiveParams);
        this.journal.append({ type: "settings.updated", payload: { settings } });
        if (params.releaseAutoArchiveHours !== undefined) {
          this.releaseService.archiveExpiredReleases();
        }
        return { settings };
      },

      "orchestration.listCooldowns": () => ({
        cooldowns: this.featureFlags.v2Orchestration ? this.modelCooldownLedger.listActive() : [],
      }),

      "orchestration.clearCooldowns": (params) => {
        const cleared = this.modelCooldownLedger.clear(params.cli, params.modelId);
        const cooldowns = this.featureFlags.v2Orchestration ? this.modelCooldownLedger.listActive() : [];
        this.broadcastModelCooldowns();
        return { cleared, cooldowns };
      },

      "roleProfile.list": () => ({
        profiles: this.repos.roleProfiles.list(),
        groups: this.repos.roleProfiles.listGroups(),
      }),

      "roleProfile.create": (params) => {
        const profile = this.repos.roleProfiles.create(params);
        const profiles = this.repos.roleProfiles.list();
        const groups = this.repos.roleProfiles.listGroups();
        this.journal.append({ type: "roleProfile.updated", payload: { profiles, groups } });
        return { profile, profiles, groups };
      },

      "roleProfile.update": (params) => {
        const { id, ...patch } = params;
        const profile = this.repos.roleProfiles.update(id, patch);
        const profiles = this.repos.roleProfiles.list();
        const groups = this.repos.roleProfiles.listGroups();
        this.journal.append({ type: "roleProfile.updated", payload: { profiles, groups } });
        return { profile, profiles, groups };
      },

      "roleProfile.batchUpdateGroups": (params) => {
        const profiles = this.repos.roleProfiles.batchUpdateGroups(params.assignments);
        const groups = this.repos.roleProfiles.listGroups();
        this.journal.append({ type: "roleProfile.updated", payload: { profiles, groups } });
        return { profiles, groups };
      },

      "roleProfile.delete": (params) => {
        const deleted = this.repos.roleProfiles.delete(params.id);
        if (!deleted) {
          throw new AnnaRpcError("NOT_FOUND", `Role profile not found: ${params.id}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const profiles = this.repos.roleProfiles.list();
        const groups = this.repos.roleProfiles.listGroups();
        this.journal.append({ type: "roleProfile.updated", payload: { profiles, groups } });
        return { deleted: true as const, id: params.id, profiles, groups };
      },

      "roleGroup.list": () => ({
        groups: this.repos.roleProfiles.listGroups(),
      }),

      "roleGroup.create": (params) => {
        const group = this.repos.roleProfiles.createGroup(params.name);
        const groups = this.repos.roleProfiles.listGroups();
        const profiles = this.repos.roleProfiles.list();
        this.journal.append({ type: "roleProfile.updated", payload: { profiles, groups } });
        return { group, groups };
      },

      "roleGroup.update": (params) => {
        const group = this.repos.roleProfiles.updateGroup(params.id, params.name);
        const groups = this.repos.roleProfiles.listGroups();
        const profiles = this.repos.roleProfiles.list();
        this.journal.append({ type: "roleProfile.updated", payload: { profiles, groups } });
        return { group, groups };
      },

      "roleGroup.reorder": (params) => {
        const groups = this.repos.roleProfiles.reorderGroups(params.orderedIds);
        const profiles = this.repos.roleProfiles.list();
        this.journal.append({ type: "roleProfile.updated", payload: { profiles, groups } });
        return { groups };
      },

      "roleGroup.delete": (params) => {
        this.repos.roleProfiles.deleteGroup(params.id);
        const groups = this.repos.roleProfiles.listGroups();
        const profiles = this.repos.roleProfiles.list();
        this.journal.append({ type: "roleProfile.updated", payload: { profiles, groups } });
        return { deleted: true as const, id: params.id, groups, profiles };
      },

      "global.updateAvatar": (params) => {
        const avatarUrl = this.repos.settings.setCustomAvatarUrl(params.avatarUrl);
        const settings = this.repos.settings.getFullSettings();
        this.journal.append({ type: "settings.updated", payload: { settings } });
        return { avatarUrl };
      },

      // ---- Bot Groups & Bot/SubAgent Archive/Restore ----
      "botGroup.list": () => ({
        groups: this.repos.botGroups.list(),
      }),

      "botGroup.create": (params) => {
        const raw = "group" in params ? params.group : params;
        const group = this.repos.botGroups.create(raw);
        const groups = this.repos.botGroups.list();
        this.journal.append({ type: "botGroup.updated", payload: { groups } });
        return { group, groups };
      },

      "botGroup.rename": (params) => {
        const group = this.repos.botGroups.rename(params.groupId, params.name);
        if (!group) {
          throw new AnnaRpcError("NOT_FOUND", `Project group not found: ${params.groupId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const groups = this.repos.botGroups.list();
        this.journal.append({ type: "botGroup.updated", payload: { groups } });
        return { group, groups };
      },

      "botGroup.update": (params) => {
        const group = this.repos.botGroups.update(params.groupId, {
          name: params.name,
          collapsed: params.collapsed,
          sortOrder: params.sortOrder,
        });
        if (!group) {
          throw new AnnaRpcError("NOT_FOUND", `Project group not found: ${params.groupId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const groups = this.repos.botGroups.list();
        this.journal.append({ type: "botGroup.updated", payload: { groups } });
        return { group, groups };
      },

      "botGroup.delete": (params) => {
        const existing = this.repos.botGroups.list();
        if (params.migrateToGroupId === undefined && existing.length <= 1) {
          throw new AnnaRpcError("CONFLICT", "Cannot delete the last remaining project group", JSON_RPC_ERRORS.CONFLICT);
        }
        const fallbackId =
          params.migrateToGroupId === null
            ? null
            : params.migrateToGroupId ?? existing.find((g) => g.id !== params.groupId)?.id ?? null;
        let migratedProjectIds: string[] = [];
        this.sqlite.transaction(() => {
          migratedProjectIds = this.repos.projects.migrateGroup(params.groupId, fallbackId);
          const ok = this.repos.botGroups.delete(params.groupId);
          if (!ok) {
            throw new AnnaRpcError("NOT_FOUND", `Project group not found: ${params.groupId}`, JSON_RPC_ERRORS.NOT_FOUND);
          }
        });
        const groups = this.repos.botGroups.list();
        this.journal.append({ type: "botGroup.updated", payload: { groups } });
        for (const pid of migratedProjectIds) {
          const rec = this.repos.projects.getById(pid);
          if (rec) {
            this.journal.append({
              type: "project.updated",
              projectId: rec.id,
              payload: { project: this.projectService.toProjectSummary(rec) },
            });
          }
        }
        return { deleted: true, groups };
      },

      "bot.update": (params, ctx) => {
        if (params.botId === "anna") {
          const p = (params.patch ?? {}) as Record<string, unknown>;
          const annaPatch: Record<string, unknown> = {};
          if (params.systemPrompt !== undefined) annaPatch.systemPrompt = params.systemPrompt;
          if (typeof p.systemPrompt === "string") annaPatch.systemPrompt = p.systemPrompt;
          if (typeof p.customAvatarUrl === "string" || p.customAvatarUrl === null) {
            annaPatch.customAvatarUrl = p.customAvatarUrl;
          }
          if (Object.keys(annaPatch).length > 0) {
            const settings = this.repos.settings.updateFullSettings({
              annaBotSettings: annaPatch,
            });
            this.journal.append({ type: "settings.updated", payload: { settings } });
          }
          return { updated: true };
        }
        const cur = this.repos.projects.getById(params.botId);
        const p = (params.patch ?? {}) as Record<string, unknown>;
        if (
          (p.activeTeamId !== undefined || (cur?.activeTeamId && p.enabledRoles !== undefined)) &&
          ctx.principal?.role !== "local_owner" &&
          ctx.principal?.role !== "remote_admin"
        ) {
          throw new AnnaRpcError(
            "FORBIDDEN",
            "Modifying project team assignment or team member whitelist is restricted to human admins (local_owner / remote_admin)",
            JSON_RPC_ERRORS.FORBIDDEN,
          );
        }
        const modelObj = p.model && typeof p.model === "object" ? (p.model as Record<string, unknown>) : null;
        const nextModelConfig: Record<string, unknown> = {
          ...(cur?.modelConfig ?? {}),
          ...(modelObj ?? {}),
          ...(typeof p.enableWorktree === "boolean" ? { enableWorktree: p.enableWorktree } : {}),
          ...(typeof p.enableHeartbeat === "boolean" ? { enableHeartbeat: p.enableHeartbeat } : {}),
          ...(typeof p.enableMemoryDocs === "boolean" ? { enableMemoryDocs: p.enableMemoryDocs } : {}),
          ...(typeof p.accentIndex === "number" ? { accentIndex: p.accentIndex } : {}),
          ...(p.logoMode === "auto" || p.logoMode === "monogram" ? { logoMode: p.logoMode } : {}),
        };
        const nextCli = modelObj && isCliDriverId(modelObj.cli) ? modelObj.cli : undefined;
        const nextRootPath =
          typeof p.rootPath === "string"
            ? p.rootPath
            : typeof p.path === "string"
              ? p.path
              : undefined;
        this.projectService.updateProject({
          projectId: params.botId,
          ...(typeof p.name === "string" ? { name: p.name } : {}),
          ...(nextRootPath !== undefined ? { rootPath: nextRootPath } : {}),
          ...(typeof p.groupId === "string" || p.groupId === null ? { groupId: p.groupId as string | null } : {}),
          ...(p.botKind === "dev" || p.botKind === "ops" || p.botKind === "daily" ? { botKind: p.botKind } : {}),
          ...(typeof p.avatarId === "string" ? { avatarId: p.avatarId } : {}),
          ...(typeof p.description === "string" || p.description === null
            ? { description: p.description as string | null }
            : {}),
          ...(p.permissionPolicy === "bypass" ||
          p.permissionPolicy === "ask" ||
          p.permissionPolicy === "askOnWrite" ||
          p.permissionPolicy === "readOnly" ||
          p.permissionPolicy === null
            ? { permissionPolicy: p.permissionPolicy }
            : {}),
          ...(nextCli ? { orchestratorCli: nextCli } : {}),
          ...(typeof p.budgetLimitUsd === "number" && Number.isFinite(p.budgetLimitUsd) && p.budgetLimitUsd > 0
            ? { budgetLimitUsd: p.budgetLimitUsd }
            : typeof p.costBudgetUsd === "number" && Number.isFinite(p.costBudgetUsd) && p.costBudgetUsd > 0
              ? { costBudgetUsd: p.costBudgetUsd }
              : typeof p.costBudget === "number" && Number.isFinite(p.costBudget) && p.costBudget > 0
                ? { costBudgetUsd: p.costBudget }
                : {}),
          ...(typeof p.systemPrompt === "string"
            ? { systemPrompt: p.systemPrompt }
            : params.systemPrompt !== undefined
              ? { systemPrompt: params.systemPrompt }
              : {}),
          ...(typeof p.pinned === "boolean" ? { pinned: p.pinned } : {}),
          ...(p.activeTeamId === null || typeof p.activeTeamId === "string"
            ? { activeTeamId: p.activeTeamId }
            : {}),
          ...(p.enabledRoles === null || Array.isArray(p.enabledRoles)
            ? {
                enabledRoles:
                  p.enabledRoles === null
                    ? null
                    : (p.enabledRoles as unknown[]).filter(
                        (x): x is string => typeof x === "string" && x.trim().length > 0,
                      ),
              }
            : {}),
          ...(p.roleOverrides === null || (p.roleOverrides && typeof p.roleOverrides === "object")
            ? {
                roleOverrides: p.roleOverrides as
                  | Record<string, import("@anna/shared").ProjectRoleOverrideDTO | null>
                  | null,
              }
            : {}),
          ...(typeof p.pinnedAt === "number" && Number.isInteger(p.pinnedAt) && p.pinnedAt >= 0
            ? { pinnedAt: p.pinnedAt }
            : p.pinnedAt === null
              ? { pinnedAt: null }
              : {}),
          ...(Object.keys(nextModelConfig).length > 0 ? { modelConfig: nextModelConfig } : {}),
        });
        return { updated: true };
      },

      "bot.archive": async (params) => {
        if (params.projectId === "anna") {
          throw new AnnaRpcError("CONFLICT", "Global ANNA cannot be archived", JSON_RPC_ERRORS.CONFLICT);
        }
        const project = this.repos.projects.getById(params.projectId);
        if (!project) {
          throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        this.commandBus.cleanupLegacyProjectChannel(project.id);
        const agents = this.repos.subAgents.list({ projectId: project.id });
        for (const sa of agents) {
          this.networkRecovery.cancelSession(conversationKeyFor("sub_agent", project.id, sa.id));
          this.repos.recovery.markCancelled(conversationKeyFor("sub_agent", project.id, sa.id), {
            channel: "sub_agent",
            projectId: project.id,
            subAgentId: sa.id,
          });
          if (sa.status === "running") {
            await this.lifecycleService.controlSubAgent({ subAgentId: sa.id, action: "pause" });
          }
        }
        this.sqlite.transaction(() => {
          this.repos.projects.update(project.id, { status: "archived" });
          this.journal.append({
            type: "project.archived",
            projectId: project.id,
            payload: { projectId: project.id },
          });
        });
        return { archived: true };
      },

      "bot.restore": (params) => ({
        restored: true,
        project: this.projectService.restoreProject(params.projectId),
      }),

      "bot.delete": (params) => this.projectService.deleteProject(params.projectId),

      "bot.stop": async (params) => {
        if (params.botId === "anna") {
          await this.commandBus.abortChannel({ channel: "anna" });
        } else {
          this.commandBus.cleanupLegacyProjectChannel(params.botId);
          // Targeted stop: cancel recovery & pause running sub-agents belonging to this project (never interrupts ANNA!)
          const agents = this.repos.subAgents.list({ projectId: params.botId });
          for (const sa of agents) {
            this.networkRecovery.cancelSession(conversationKeyFor("sub_agent", params.botId, sa.id));
            this.repos.recovery.markCancelled(conversationKeyFor("sub_agent", params.botId, sa.id), {
              channel: "sub_agent",
              projectId: params.botId,
              subAgentId: sa.id,
            });
            if (sa.status === "running") {
              await this.lifecycleService.controlSubAgent({ subAgentId: sa.id, action: "pause" });
            }
          }
        }
        return { stopped: true };
      },

      "subagent.archive": (params) =>
        this.lifecycleService.archiveSubAgent((params.subAgentId ?? params.agentId)!),

      "subagent.archiveCompleted": (params) =>
        this.lifecycleService.archiveCompletedSubAgents(params),

      "subagent.restore": (params) =>
        this.lifecycleService.restoreSubAgent((params.subAgentId ?? params.agentId)!),

      "subagent.stop": (params) =>
        this.lifecycleService.controlSubAgent({
          subAgentId: (params.subAgentId ?? params.agentId)!,
          action: "pause",
        }),

      "subagent.rename": (params) =>
        this.lifecycleService.renameSubAgent({
          subAgentId: (params.subAgentId ?? params.agentId)!,
          ...(params.code !== undefined ? { code: params.code } : {}),
          ...(params.taskTitle !== undefined ? { taskTitle: params.taskTitle } : {}),
        }),

      "subagent.setBypassOrchestrator": (params) =>
        this.lifecycleService.setBypassOrchestrator({
          subAgentId: (params.subAgentId ?? params.agentId)!,
          bypassOrchestrator: params.bypassOrchestrator,
        }),

      "subagent.setAgentRole": (params) =>
        this.lifecycleService.setAgentRole({
          subAgentId: (params.subAgentId ?? params.agentId)!,
          agentRole: params.agentRole,
        }),

      // ---- Event Hooks ----
      "hook.list": (params) => ({
        hooks: this.hookService.list(params),
      }),

      "hook.upsert": (params) => {
        const raw = "rule" in params ? params.rule : params;
        return { hook: this.hookService.upsert(raw) };
      },

      "hook.delete": (params) => this.hookService.delete((params.hookId ?? params.id)!),

      "hook.toggle": (params) => ({
        hook: this.hookService.toggle((params.hookId ?? params.id)!, params.enabled),
      }),

      "hook.test": (params) => this.hookService.testHook((params.hookId ?? params.id)!),

      // ---- Schedules / Cron & Heartbeat (croner) ----
      "schedule.list": (params) => ({
        schedules: this.schedulerService.list(params),
      }),

      "schedule.upsert": (params, ctx) => {
        const raw = "task" in params ? params.task : params;
        const callerSource =
          ctx.principal?.role === "bot_worker"
            ? "mcp"
            : ctx.principal?.role === "local_owner"
              ? "local_human"
              : "remote";
        return {
          schedule: this.schedulerService.upsert({
            ...raw,
            callerSource,
          }),
        };
      },
      "schedule.confirmCommand": (params) => ({
        schedule: this.schedulerService.confirmCommand(params.scheduleId),
      }),

      "schedule.delete": (params) =>
        this.schedulerService.delete((params.scheduleId ?? params.id)!),

      "schedule.toggle": (params) => ({
        schedule: this.schedulerService.toggle((params.scheduleId ?? params.id)!, params.enabled),
      }),

      "schedule.runNow": (params) =>
        this.schedulerService.runNow((params.scheduleId ?? params.id)!),

      "schedule.runs": (params) => ({
        runs: this.schedulerService.listRuns((params.scheduleId ?? params.id)!, params.limit ?? 30),
      }),

      // ---- Local CLI Single-Active Account Management (Native CLI Only) ----
      "cli.accountStatus": (params) =>
        this.cliAccountService.accountStatus((params.driver ?? params.cli)!),

      "cli.login": (params) =>
        this.cliAccountService.login({
          driver: (params.driver ?? params.cli)!,
          label: params.label,
          accountId: params.accountId,
          email: params.email,
        }),

      "cli.logout": (params) =>
        this.cliAccountService.logout((params.driver ?? params.cli)!),

      "cli.switchAccount": (params) =>
        this.cliAccountService.switchAccount({
          driver: (params.driver ?? params.cli)!,
          accountId: (params.accountId ?? params.targetAccountId)!,
        }),

      "cli.addAccount": (params) => {
        const driver = (params.driver ?? params.cli)!;
        const account = this.repos.cliAccounts.registerInactive({
          id: params.id,
          driver,
          label: params.label,
          accountEmail: params.email,
          planLabel: params.plan ?? "Pro",
        });
        const accounts = this.repos.cliAccounts.listByDriver(driver);
        this.journal.append({ type: "cli.accountUpdated", payload: { driver, accounts } });
        return { account, accounts };
      },

      // Exact frontend annaClient.ts aliases
      "cli.account.status": (params) =>
        this.cliAccountService.accountStatus((params.driver ?? params.cli)!),

      "cli.account.login": (params) =>
        this.cliAccountService.login({
          driver: (params.driver ?? params.cli)!,
          label: params.label,
          accountId: params.accountId,
          email: params.email,
        }),

      "cli.account.logout": (params) =>
        this.cliAccountService.logout((params.driver ?? params.cli)!),

      "cli.account.switch": (params) =>
        this.cliAccountService.switchAccount({
          driver: (params.driver ?? params.cli)!,
          accountId: (params.accountId ?? params.targetAccountId)!,
        }),

      "cli.account.add": (params) => {
        const driver = (params.driver ?? params.cli)!;
        const account = this.repos.cliAccounts.registerInactive({
          id: params.id,
          driver,
          label: params.label,
          accountEmail: params.email,
          planLabel: params.plan ?? "Pro",
        });
        const accounts = this.repos.cliAccounts.listByDriver(driver);
        this.journal.append({ type: "cli.accountUpdated", payload: { driver, accounts } });
        return { account, accounts };
      },

      // ---- Agent execution audit trail ----
      "audit.list": (params) => {
        this.traceService.flushPendingItems();
        return this.repos.agentTraces.listWithTurns(params);
      },

      "audit.getDetail": (params) => {
        this.traceService.flushPendingItems();
        return { entry: this.repos.agentTraces.getDetail(params.id, params.turnId) };
      },

      "audit.get": (params) => {
        this.traceService.flushPendingItems();
        return { entry: this.repos.agentTraces.getDetail(params.id, params.turnId) };
      },

      "audit.stats": (params) => this.traceService.stats(params),

      "audit.usageStats": (params) => this.traceService.stats(params),

      // ---- Calendar & Agenda Persistence ----
      "calendar.list": (params) => ({
        events: this.repos.calendar.list(params.date),
      }),

      "calendar.addEvent": (params) => {
        const raw = "event" in params ? params.event : params;
        const event = this.repos.calendar.add(raw);
        const events = this.repos.calendar.list();
        this.journal.append({ type: "calendar.updated", payload: { events } });
        return { event, events };
      },

      "calendar.toggleEvent": (params) => {
        const event = this.repos.calendar.toggle(params.eventId);
        if (!event) {
          throw new AnnaRpcError("NOT_FOUND", `Calendar event not found: ${params.eventId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const events = this.repos.calendar.list();
        this.journal.append({ type: "calendar.updated", payload: { events } });
        return { event, events };
      },

      "calendar.deleteEvent": (params) => {
        const ok = this.repos.calendar.delete(params.eventId);
        if (!ok) {
          throw new AnnaRpcError("NOT_FOUND", `Calendar event not found: ${params.eventId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const events = this.repos.calendar.list();
        this.journal.append({ type: "calendar.updated", payload: { events } });
        return { deleted: true, eventId: params.eventId, events };
      },

      "calendar.updateEvent": (params) => {
        const { eventId, patch } = params;
        const event = this.repos.calendar.update(eventId, patch);
        if (!event) {
          throw new AnnaRpcError("NOT_FOUND", `Calendar event not found: ${eventId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const events = this.repos.calendar.list();
        this.journal.append({ type: "calendar.updated", payload: { events } });
        return { event, events };
      },

      // ---- Calendar 「收藏区」 Bookmarks ----
      "bookmark.list": (params) => ({
        bookmarks: this.bookmarkService.list(params.category),
      }),

      "bookmark.add": (params) => this.bookmarkService.add(params),

      "bookmark.update": (params) => this.bookmarkService.update(params.bookmarkId, params.patch),

      "bookmark.delete": (params) => this.bookmarkService.delete(params.bookmarkId),

      // ---- Briefing 「交付面板」 Deliverables ----
      "deliverables.list": (params) => ({
        deliverables: this.deliverableService.list({
          status: params.status,
          projectId: params.projectId,
        }),
      }),
      "deliverables.create": (params) => this.deliverableService.create(params),
      "deliverables.markViewed": (params) => this.deliverableService.markViewed(params.id),
      "deliverables.archive": (params) => this.deliverableService.archive(params.id),
      "deliverables.unarchive": (params) => this.deliverableService.unarchive(params.id),
      "deliverables.archiveAll": (params) => this.deliverableService.archiveAll(params.projectId),
      "deliverables.delete": (params) => this.deliverableService.delete(params.id),

      // ---- Briefing V2: Task Cards & Release Reconciliation ----
      "taskCard.list": (params) => ({
        cards: this.taskCardService.listCards({
          projectId: params.projectId,
          statuses: params.statuses,
          limit: params.limit,
        }),
      }),
      "taskCard.get": (params) => ({
        card: this.taskCardService.getCard(params.cardId),
      }),
      "taskCard.createTodo": (params) => ({
        card: this.taskCardService.createTodoCard({
          projectId: params.projectId,
          title: params.title,
          goalSummary: params.goalSummary,
          specMd: params.specMd,
          kind: params.kind,
          checklist: params.checklist,
          roleId: params.roleId,
          workerCode: params.workerCode,
          isolationMode: params.isolationMode,
          cliDriver: params.cliDriver,
          modelId: params.modelId,
          thinking: params.thinking,
          allowedPaths: params.allowedPaths,
        }),
      }),
      "taskCard.updateTodo": (params) => ({
        card: this.taskCardService.updateTodoCard({
          cardId: params.cardId,
          title: params.title,
          goalSummary: params.goalSummary,
          specMd: params.specMd,
          kind: params.kind,
          checklist: params.checklist,
          roleId: params.roleId,
          workerCode: params.workerCode,
          isolationMode: params.isolationMode,
          cliDriver: params.cliDriver,
          modelId: params.modelId,
          thinking: params.thinking,
          allowedPaths: params.allowedPaths,
        }),
      }),
      "taskCard.discardTodo": (params) => ({
        card: this.taskCardService.discardTodoCard(params.cardId, params.reason),
      }),
      "taskCard.startTodo": async (params) => {
        const bridge = await this.commandBus.getMcpBridge();
        return bridge.startTodoTaskCard({
          cardId: params.cardId,
          roleId: params.roleId,
          workerCode: params.workerCode,
          subAgentId: params.subAgentId,
          isolationMode: params.isolationMode,
          cliDriver: params.cliDriver,
          modelId: params.modelId,
          thinking: params.thinking,
          allowedPaths: params.allowedPaths,
          forceNewSlot: params.forceNewSlot,
          autoStart: params.autoStart,
          userConfirmedOverride: true,
        });
      },
      "taskCard.startTodos": async (params) => {
        const bridge = await this.commandBus.getMcpBridge();
        return bridge.startTodoTaskCards({
          cardIds: params.cardIds,
          projectId: params.projectId,
          forceNewSlot: params.forceNewSlot,
          autoStart: params.autoStart,
          userConfirmedOverride: true,
        });
      },
      "taskCard.archiveExempt": (params) => ({
        card: this.taskCardService.archiveExemptCard(params.cardId, params.reason, params.channels),
      }),
      "taskCard.exempt": (params) => ({
        card: this.taskCardService.archiveExemptCard(params.cardId, params.reason, params.channels),
      }),
      "taskCard.confirmDelivery": (params) =>
        this.taskCardService.confirmDeliveryCard(params.cardId, params.reason),
      "release.list": (params) => ({
        releases: this.releaseService.listReleases({
          projectId: params.projectId,
          limit: params.limit,
        }),
      }),
      "release.preview": (params) =>
        this.releaseService.previewRelease(params.projectId, params.channels, params.profileId),
      "release.confirm": (params) =>
        this.releaseService.confirmRelease({
          projectId: params.projectId,
          channels: params.channels,
          profileId: params.profileId,
          profileIds: params.profileIds,
          version: params.version,
          summaryMd: params.summaryMd,
          packageCmd: params.packageCmd,
          artifactPaths: params.artifactPaths,
          skipPrebuiltCheck: params.skipPrebuiltCheck,
        }),
      "release.record": (params) =>
        this.releaseService.recordRelease({
          projectId: params.projectId,
          channelId: (params.channelId ?? params.profileId)!,
          channelName: params.channelName,
          version: params.version,
          targetCommit: params.targetCommit,
          artifactPaths: params.artifactPaths,
          remoteArtifacts: params.remoteArtifacts,
          summaryMd: params.summaryMd,
          persistToManifest: params.persistToManifest,
          recordedBy: "user",
        }),
      "release.sniff": (params) => this.releaseService.sniffReleaseChannels(params.projectId),
      "release.applySniff": (params) => {
        const res = this.releaseService.applySniffedChannels({
          projectId: params.projectId,
          channels: params.channels,
          overwrite: params.overwrite,
        });
        const project = res.project ?? this.projectService.getProject(params.projectId);
        return {
          created: res.created,
          existed: res.existed,
          manifestPath: res.manifestPath,
          channels: res.channels,
          seededWatermarks: res.seededWatermarks,
          project,
        };
      },
      "release.archive": (params) => ({
        release: this.releaseService.archiveRelease(params.releaseId),
      }),
      "release.detectProfiles": (params) => {
        const res = this.releaseService.detectAndGenerateReleaseProfiles(params.projectId);
        const project = res.project ?? this.projectService.getProject(params.projectId);
        return {
          created: res.created,
          existed: res.existed,
          manifestPath: res.manifestPath,
          profiles: res.profiles,
          project,
        };
      },
      "release.skipChannel": (params) =>
        this.releaseService.skipChannelRelease({
          projectId: params.projectId,
          channelId: params.channelId,
          reason: params.reason,
        }),
      "project.setReleaseChannels": (params) => {
        const updated = this.repos.projects.setReleaseChannels(params.projectId, params.channels);
        if (!updated) {
          throw new AnnaRpcError("NOT_FOUND", `Project ${params.projectId} not found`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const summary = this.projectService.toProjectSummary(updated);
        this.journal.append({
          type: "project.updated",
          projectId: updated.id,
          payload: { project: summary },
        });
        return { project: summary };
      },

      // ---- Right-pane plugin agent channel (isolated plugin-scoped conversations) ----
      "plugin.agent.list": (params) => this.pluginAgentService.listAgents(params.pluginId),
      "plugin.agent.create": (params) => this.pluginAgentService.createAgent(params),
      "plugin.agent.session.open": (params) => this.pluginAgentService.openSession(params),
      "plugin.agent.session.send": (params) => this.pluginAgentService.send(params),
      "plugin.agent.session.history": (params) => this.pluginAgentService.history(params.sessionId, params.limit),
      "plugin.agent.session.abort": (params) => this.pluginAgentService.abort(params.sessionId),

      // ---- Ephemeral `/side` floating drawer pure-chat (in-memory, independent of chat_queue) ----
      "sideThread.list": (params) => this.sideThreadService.list(params.parentConversationKey),
      "sideThread.create": (params) => this.sideThreadService.create(params),
      "sideThread.send": (params) => this.sideThreadService.send(params),
      "sideThread.cancel": (params) => this.sideThreadService.cancel(params.threadId),
      "sideThread.close": (params) => this.sideThreadService.close(params.threadId),

      // ---- Web / `nsh` Independent Visual Pin Annotator (`visualReview.*`) ----
      "visualReview.open": (params) => this.visualReviewService.open(params),
      "visualReview.list": (params) => this.visualReviewService.list(params),
      "visualReview.discoverTargets": (params) =>
        this.visualReviewService.discoverTargets(params.projectId),
      "visualReview.submit": (params, ctx) => this.visualReviewService.submit(params, ctx.principal),
      "visualReview.close": (params) => this.visualReviewService.close(params.sessionId),

      // ---- `.annaplugin` Package Management (`~/.anna/plugins/<id>/`) & Windows File Association ----
      "plugin.package.list": () => this.pluginPackageService.list(),
      "plugin.package.inspect": (params) => this.pluginPackageService.inspect(params),
      "plugin.package.install": (params) => this.pluginPackageService.install(params),
      "plugin.package.checkUpdates": (params) => this.pluginPackageService.checkUpdates(params.pluginId),
      "plugin.package.setEnabled": (params) =>
        this.pluginPackageService.setEnabled(params.pluginId, params.enabled),
      "plugin.package.uninstall": (params) => this.pluginPackageService.uninstall(params.pluginId),
      "plugin.association.status": (params) => this.pluginPackageService.getAssociationStatus(params.exePath),
      "plugin.association.ensure": (params) => this.pluginPackageService.ensureFileAssociation(params.exePath),

      // ---- Local & Project Skills Discovery & Management ----
      "skills.list": (params) => ({
        skills: this.skillsService.list(params.projectId),
      }),
      "skills.catalog": (params) =>
        this.skillsService.getCatalog({
          projectId: params.projectId,
          forceRefresh: params.forceRefresh,
        }),
      "skills.inspect": (params) => this.skillsService.inspect(params.skillId, params.projectId),
      "skills.previewImport": (params) => this.skillsService.previewImport(params),
      "skills.import": (params) => this.skillsService.importSkills(params),
      "skills.create": (params) => this.skillsService.createSkill(params),
      "skills.update": (params) => this.skillsService.updateSkill(params),
      "skills.adoptExternal": (params) => this.skillsService.adoptExternal(params),
      "skills.sync": (params) => this.skillsService.syncAll(params.skillId),
      "skills.reload": (params) =>
        this.skillsService.reload({
          skillId: params.skillId,
          forceRefresh: params.forceRefresh,
        }),
      "skills.checkUpdates": (params) => this.skillsService.checkUpdates(params.skillId),
      "skills.upgrade": (params) => this.skillsService.upgradeSkill(params.skillId),
      "skills.delete": (params) => this.skillsService.deleteSkill(params.skillId),
      "skills.watchLease": (params) =>
        this.skillsService.setWatchLease(params.active, params.leaseMs),
      "skills.group.list": () => ({ groups: this.skillsService.listGroups() }),
      "skills.group.create": (params) => this.skillsService.createGroup(params),
      "skills.group.update": (params) => this.skillsService.updateGroup(params),
      "skills.group.delete": (params) => this.skillsService.deleteGroup(params.groupId),
      "skills.tags.set": (params) => this.skillsService.setSkillTags(params.skillId, params.tags),

      // ---- Remote Control, Relay & Cross-Machine Peers (REMOTE) ----
      "remote.getConfig": () => ({
        config: this.remoteService.getConfig(),
      }),
      "remote.updateConfig": (params) => ({
        config: this.remoteService.updateConfig(params),
      }),
      "remote.createPairing": (params) => ({
        pairing: this.remoteService.createPairing(params),
      }),
      "remote.exchangePairing": (params) => this.remoteService.exchangePairing(params),
      "remote.listDevices": (params) => ({
        devices: this.remoteService.listDevices(Boolean(params.includeRevoked)),
      }),
      "remote.revokeDevice": (params) => this.remoteService.revokeDevice(params.deviceId),
      "remote.setDeviceRole": (params) =>
        this.remoteService.setDeviceRole(params.deviceId, params.role),
      "remote.listPeers": () => ({
        peers: this.remotePeerManager.listPeers(),
      }),
      "remote.addPeer": (params) => this.remotePeerManager.addPeer(params),
      "remote.renamePeer": (params) =>
        this.remotePeerManager.renamePeer(params.peerId, params.customName),
      "remote.updatePeerPrefs": (params) => this.remotePeerManager.updatePeerPrefs(params),
      "remote.removePeer": (params) => this.remotePeerManager.removePeer(params.peerId),
      "remote.sendToPeer": (params) => this.remotePeerManager.sendToPeer(params),
      "remote.getPeerSnapshot": async (params) => ({
        snapshot: await this.remotePeerManager.getPeerSnapshot(
          params.peerId,
          params.refresh !== false,
        ),
      }),
      "remote.pingPeer": (params) => this.remotePeerManager.pingPeer(params.peerId),
      "remote.getPeerOverview": async (params) => ({
        overview: await this.remotePeerManager.getPeerOverview(
          params.peerId,
          params.refresh !== false,
        ),
      }),
      "remote.sendPrompt": (params) => this.remotePeerManager.sendPrompt(params),
      "remote.proxyCommand": (params) => this.remotePeerManager.proxyCommand(params),
      "remote.getPeerMainChat": async (params) => ({
        chat: await this.remotePeerManager.getPeerMainChat(params),
      }),
      "remote.getPeerBriefing": (params) => this.remotePeerManager.getPeerBriefing(params),

      // ---- FastSH Windows Command Executor & MCP Manager ----
      "fastsh.getStatus": (params) => this.fastshManager.getStatus(params),
      "fastsh.setConfig": (params) => this.fastshManager.setConfig(params),
      "fastsh.install": (params) => this.fastshManager.install(params),
      "fastsh.update": (params) => this.fastshManager.update(params),
      "fastsh.uninstall": () => this.fastshManager.uninstall(),
      "fastsh.doctor": () => this.fastshManager.doctor(),
      "fastsh.reloadIdleWorkers": () => this.fastshManager.reloadIdleWorkers(),

      // ---- huacnlee/cargo Managed Rust Build Cache ----
      "tools.cargo.getStatus": (params) => this.cargoCacheManager.getStatus(params),
      "tools.cargo.install": (params) => this.cargoCacheManager.install(params),
      "tools.cargo.update": (params) => this.cargoCacheManager.update(params),
      "tools.cargo.uninstall": () => this.cargoCacheManager.uninstall(),
      "tools.cargo.setEnabled": (params) => this.cargoCacheManager.setEnabled(params.enabled),
      "tools.cargo.setConfig": (params) => this.cargoCacheManager.setConfig(params),

      // ---- Declarative Custom CLI Tool Registry (~/.anna/tools/*.json) ----
      "tools.listCustom": (params) => this.customToolsService.listTools(params),
      "tools.upsertCustom": (params) => this.customToolsService.upsertTool(params),
      "tools.deleteCustom": (params) => this.customToolsService.deleteTool(params.id),
      "tools.detectCustom": (params) => this.customToolsService.detectTools(params.id),

      // ---- External MCP Server Registry & Agent Targeting ----
      "mcp.list": (params) => ({
        servers: this.externalMcpService.list(params),
      }),
      "mcp.create": (params) => ({
        server: this.externalMcpService.create(params),
      }),
      "mcp.update": (params) => {
        const id = (params.id ?? params.serverId)!;
        return {
          server: this.externalMcpService.update(id, params),
        };
      },
      "mcp.delete": (params) => this.externalMcpService.delete((params.id ?? params.serverId)!),
      "mcp.toggle": (params) => ({
        server: this.externalMcpService.toggle((params.id ?? params.serverId)!, params.enabled),
      }),
      "mcp.validateJson": (params) => this.externalMcpService.validateJson(params.json),
      "mcp.importJson": (params) => this.externalMcpService.importJson(params),

      // ---- Wave 1 O-P0-3: anna.yaml, *.localhost Subdomain Proxy & Port Attribution ----
      "project.getAnnaYaml": (params) => {
        const project = this.repos.projects.getById(params.projectId);
        if (!project) {
          throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const allowProxyEnv = this.repos.settings.getFullSettings().allowProxyEnvInAnnaYaml === true;
        return {
          inspection: inspectProjectAnnaYaml(project.rootPath, project.annaYamlApprovedSha256, { allowProxyEnv }),
        };
      },
      "project.approveAnnaYaml": (params) => {
        const project = this.repos.projects.getById(params.projectId);
        if (!project) {
          throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const allowProxyEnv = this.repos.settings.getFullSettings().allowProxyEnvInAnnaYaml === true;
        if (params.revoke) {
          this.repos.projects.setAnnaYamlApprovedSha256(project.id, null);
          const inspection = inspectProjectAnnaYaml(project.rootPath, null, { allowProxyEnv });
          return { approved: false, approvedSha256: null, inspection };
        }
        const current = inspectProjectAnnaYaml(project.rootPath, project.annaYamlApprovedSha256, { allowProxyEnv });
        if (!current.exists || !current.sha256) {
          throw new AnnaRpcError("NOT_FOUND", `No anna.yaml found in project ${project.name}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        if (current.errors.length > 0 || !current.config) {
          throw new AnnaRpcError(
            "INVALID_PARAMS",
            `anna.yaml validation failed: ${current.errors.join("; ")}`,
            JSON_RPC_ERRORS.INVALID_PARAMS,
          );
        }
        if (params.sha256 && params.sha256.trim() !== current.sha256) {
          throw new AnnaRpcError(
            "CONFLICT",
            `anna.yaml digest changed since preview (expected ${params.sha256}, actual ${current.sha256})`,
            JSON_RPC_ERRORS.CONFLICT,
          );
        }
        this.repos.projects.setAnnaYamlApprovedSha256(project.id, current.sha256);
        const updated = inspectProjectAnnaYaml(project.rootPath, current.sha256, { allowProxyEnv });
        return { approved: updated.approved, approvedSha256: current.sha256, inspection: updated };
      },
      "proxy.listRoutes": (params) => ({
        routes: this.proxyRegistry.list({
          projectId: params.projectId,
          subAgentId: params.subAgentId,
        }),
      }),
      "proxy.registerRoute": (params) => {
        const sa = params.subAgentId ? this.repos.subAgents.getById(params.subAgentId) : null;
        const route = this.proxyRegistry.register({
          subdomain: params.subdomain,
          targetPort: params.targetPort,
          projectId: params.projectId ?? sa?.projectId ?? null,
          subAgentId: sa?.id ?? params.subAgentId ?? null,
          subAgentCode: sa?.code ?? null,
          serviceName: params.serviceName ?? null,
        });
        return { route };
      },
      "proxy.unregisterRoute": (params) => ({
        removed: this.proxyRegistry.unregister(params.subdomain),
        subdomain: params.subdomain,
      }),
      "ports.list": (params) =>
        this.portInspector.listListeningPorts({
          projectId: params.projectId,
          subAgentId: params.subAgentId,
          onlyAnnaOwned: params.onlyAnnaOwned,
        }),
      "ports.kill": (params, ctx) =>
        this.portInspector.killPortProcess({
          ...params,
          callerRole: ctx.principal?.role,
        }),

      // ---- Wave 1 N-P0-3: Operation-Level RBAC Matrix Introspection ----
      "rbac.getMatrix": () => getSerializableRbacMatrix(),

      // ---- Wave 2 N-P0-1 + C-113: Unified Role/Profile Catalog, Bot ToolPolicy & ProjectTeamTemplate ----
      "profile.list": (params) => ({
        profiles: listUnifiedAgentProfileViews(this.repos, params.includeBuiltin),
      }),
      "profile.get": (params) => {
        const resolved = resolveUnifiedRoleOrProfile(this.repos, params.profileId);
        if (!resolved) return { profile: null };
        const profile = resolved.roleProfile
          ? {
              ...roleProfileToAgentProfileDTO(resolved.roleProfile),
              toolPolicy: resolved.toolPolicy,
            }
          : resolved.legacyAgentProfile;
        return { profile };
      },
      "profile.upsert": (params) => {
        const existingRole = params.id ? this.repos.roleProfiles.getByIdOrCode(params.id) : null;
        if (existingRole) {
          const updatedRole = this.repos.roleProfiles.update(existingRole.id, {
            name: params.name,
            description: params.notes,
            isolationMode: params.isolationMode,
            ...(params.provider || params.model || params.thinking
              ? {
                  primaryModel: {
                    cli: params.provider ?? existingRole.primaryModel.cli,
                    modelId: params.model ?? existingRole.primaryModel.modelId,
                    thinking: params.thinking ?? existingRole.primaryModel.thinking,
                    ...(existingRole.primaryModel.context
                      ? { context: existingRole.primaryModel.context }
                      : {}),
                  },
                }
              : {}),
            ...(params.toolPolicy ? { toolPolicy: params.toolPolicy } : {}),
            ...(params.skills ? { skills: params.skills } : {}),
            ...(params.bypassOrchestrator !== undefined
              ? { bypassOrchestrator: params.bypassOrchestrator }
              : {}),
          });
          this.journal.append({
            type: "roleProfile.updated",
            payload: { profiles: this.repos.roleProfiles.list() },
          });
          return {
            profile: roleProfileToAgentProfileDTO(updatedRole),
            profiles: listUnifiedAgentProfileViews(this.repos, true),
          };
        }
        const profile = this.repos.agentProfiles.upsertProfile(params);
        return {
          profile,
          profiles: listUnifiedAgentProfileViews(this.repos, true),
        };
      },
      "profile.delete": (params) => {
        const deleted = this.repos.agentProfiles.deleteProfile(params.profileId);
        return {
          deleted,
          profileId: params.profileId,
          profiles: listUnifiedAgentProfileViews(this.repos, true),
        };
      },
      "profile.listScopedMemory": (params) => ({
        items: this.repos.agentProfiles.listScopedMemoryUnified(
          params.profileId,
          params.projectId,
          params.limit,
        ),
      }),
      "profile.writeScopedMemory": (params) => {
        const resolved = resolveUnifiedRoleOrProfile(this.repos, params.profileId);
        return {
          item: this.repos.agentProfiles.writeScopedMemory({
            profileId: params.profileId,
            projectId: params.projectId ?? null,
            content: params.content,
            resolvedRole: resolved?.roleProfile ?? null,
          }),
        };
      },
      "team.list": (params) => ({
        teams: this.repos.agentProfiles.listTeams(params.projectId),
      }),
      "team.upsert": (params) => {
        const team = this.repos.agentProfiles.upsertTeam(params);
        return {
          team,
          teams: this.repos.agentProfiles.listTeams(params.projectId ?? undefined),
        };
      },
      "team.delete": (params) => {
        const deleted = this.repos.agentProfiles.deleteTeam(params.teamId);
        return {
          deleted,
          teamId: params.teamId,
          teams: this.repos.agentProfiles.listTeams(),
        };
      },
      "team.applyToProject": async (params) => {
        const team = this.repos.agentProfiles.getTeam(params.teamId);
        if (!team) {
          throw new AnnaRpcError("NOT_FOUND", `Team template not found: ${params.teamId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const project = this.repos.projects.getById(params.projectId);
        if (!project) {
          throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const spawned = [];
        const skipped: Array<{ profileId: string; reason: string }> = [];
        const resolvedMembers = team.members.map((member) => ({
          member,
          resolved: resolveUnifiedRoleOrProfile(this.repos, member.profileId),
        }));
        const boundRoleIds: string[] = [];
        for (const item of resolvedMembers) {
          if (item.resolved?.roleId && !boundRoleIds.includes(item.resolved.roleId)) {
            boundRoleIds.push(item.resolved.roleId);
          }
        }
        const updatedProj = this.repos.projects.update(project.id, {
          activeTeamId: team.id,
          ...(boundRoleIds.length > 0 ? { enabledRoles: boundRoleIds } : {}),
        });
        const projectSummary = updatedProj ? this.projectService.toProjectSummary(updatedProj) : undefined;
        if (projectSummary) {
          this.journal.append({
            type: "project.updated",
            projectId: project.id,
            payload: { project: projectSummary },
          });
        }
        for (const { member, resolved } of resolvedMembers) {
          if (!resolved) {
            skipped.push({ profileId: member.profileId, reason: "Profile not found" });
            continue;
          }
          const existing = this.repos.subAgents
            .list({ projectId: project.id, includeArchived: false })
            .find(
              (w) =>
                (resolved.roleId && w.roleId === resolved.roleId) ||
                w.profileId === resolved.id ||
                w.profileId === member.profileId ||
                (member.slotName && w.code.toLowerCase() === member.slotName.trim().toLowerCase()),
            );
          if (existing) {
            skipped.push({ profileId: resolved.id, reason: `Already active as ${existing.code}` });
            continue;
          }
          const sa = await this.lifecycleService.spawnSubAgent({
            projectId: project.id,
            code: member.slotName || resolved.code || undefined,
            taskTitle: `${resolved.name} 待命槽位`,
            taskSummary: (member.notesOverride || resolved.description || resolved.name).slice(0, 100),
            ...(resolved.roleId ? { roleId: resolved.roleId } : {}),
            profileId: resolved.id,
            isolationMode: member.isolationModeOverride ?? resolved.isolationMode,
            bypassOrchestrator: resolved.bypassOrchestrator,
            autoStart: Boolean(params.autoStart && member.autoSpawn),
          });
          spawned.push(sa);
        }
        return {
          team,
          projectId: project.id,
          ...(projectSummary ? { project: projectSummary } : {}),
          ...(updatedProj?.enabledRoles ? { enabledRoles: updatedProj.enabledRoles } : {}),
          spawned,
          skipped,
        };
      },
      "project.addTeamMember": async (params, ctx) => {
        if (ctx.principal?.role !== "local_owner" && ctx.principal?.role !== "remote_admin") {
          throw new AnnaRpcError(
            "FORBIDDEN",
            "Adding project team members is restricted to human admins (local_owner / remote_admin)",
            JSON_RPC_ERRORS.FORBIDDEN,
          );
        }
        const project = this.repos.projects.getById(params.projectId);
        if (!project) {
          throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const role = this.repos.roleProfiles.getByIdOrCode(params.roleId);
        if (!role) {
          throw new AnnaRpcError("NOT_FOUND", `Role profile not found: ${params.roleId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const allRoles = this.repos.roleProfiles.list();
        const baseIds =
          project.enabledRoles === null
            ? allRoles.map((r) => r.id)
            : project.enabledRoles.map((ref) => {
                const m = allRoles.find(
                  (r) => r.id.toLowerCase() === ref.toLowerCase() || r.code.toLowerCase() === ref.toLowerCase(),
                );
                return m ? m.id : ref;
              });
        const nextEnabled = Array.from(new Set([...baseIds, role.id]));
        const updated = this.repos.projects.update(project.id, { enabledRoles: nextEnabled })!;
        const summary = this.projectService.toProjectSummary(updated);
        this.journal.append({
          type: "project.updated",
          projectId: updated.id,
          payload: { project: summary },
        });
        let spawned: SubAgentDTO | null = null;
        if (params.spawnStandbySlot) {
          const existing = this.repos.subAgents
            .list({ projectId: project.id, includeArchived: false })
            .find((w) => w.roleId === role.id || w.profileId === role.id);
          if (!existing) {
            spawned = await this.lifecycleService.spawnSubAgent({
              projectId: project.id,
              code: role.code,
              taskTitle: `${role.name} 待命槽位`,
              taskSummary: (role.description || role.name).slice(0, 100),
              roleId: role.id,
              profileId: role.id,
              isolationMode: role.isolationMode,
              bypassOrchestrator: role.bypassOrchestrator,
              autoStart: false,
            });
          }
        }
        return {
          project: summary,
          enabledRoles: nextEnabled,
          roles: resolveEffectiveProjectRoles(allRoles, updated),
          spawned,
        };
      },
      "project.removeTeamMember": (params, ctx) => {
        if (ctx.principal?.role !== "local_owner" && ctx.principal?.role !== "remote_admin") {
          throw new AnnaRpcError(
            "FORBIDDEN",
            "Removing project team members is restricted to human admins (local_owner / remote_admin)",
            JSON_RPC_ERRORS.FORBIDDEN,
          );
        }
        const project = this.repos.projects.getById(params.projectId);
        if (!project) {
          throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const role = this.repos.roleProfiles.getByIdOrCode(params.roleId);
        const needle = params.roleId.trim().toLowerCase();
        const allRoles = this.repos.roleProfiles.list();
        const currentIds =
          project.enabledRoles === null
            ? allRoles.map((r) => r.id)
            : [...project.enabledRoles];
        const nextEnabled = currentIds.filter((ref) => {
          const low = ref.trim().toLowerCase();
          if (low === needle) return false;
          if (role && (low === role.id.toLowerCase() || low === role.code.toLowerCase())) return false;
          return true;
        });
        const updated = this.repos.projects.update(project.id, { enabledRoles: nextEnabled })!;
        const summary = this.projectService.toProjectSummary(updated);
        this.journal.append({
          type: "project.updated",
          projectId: updated.id,
          payload: { project: summary },
        });
        return {
          project: summary,
          enabledRoles: nextEnabled,
          roles: resolveEffectiveProjectRoles(allRoles, updated),
        };
      },
      "subagent.setProfile": (params) => {
        const existing = this.repos.subAgents.getById(params.subAgentId);
        if (!existing) {
          throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${params.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        const resolved = params.profileId
          ? resolveUnifiedRoleOrProfile(this.repos, params.profileId)
          : null;
        if (params.profileId && !resolved) {
          throw new AnnaRpcError("NOT_FOUND", `AgentProfile not found: ${params.profileId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        // R2-P0-05 + C-113: An automationLocked Worker (e.g. external Fork PR) cannot clear its profile/role
        // or switch to ANY writable role/profile!
        if (existing.automationLocked && (!resolved || resolved.toolPolicy.allowWriteFiles !== false)) {
          throw new AnnaRpcError(
            "FORBIDDEN",
            "Cannot clear profile or assign a writable profile to an automationLocked Worker (e.g. external Fork PR)",
            JSON_RPC_ERRORS.FORBIDDEN,
          );
        }
        this.repos.subAgents.setProfileId(existing.id, resolved ? (params.profileId ?? resolved.id) : null);
        this.repos.subAgents.setRoleId(existing.id, resolved?.roleId ?? null);
        const updated =
          (resolved
            ? this.repos.subAgents.update(existing.id, {
                ...(resolved.provider ? { cliDriver: resolved.provider } : {}),
                ...(resolved.model !== null ? { modelId: resolved.model } : {}),
                ...(resolved.thinking !== null ? { thinking: resolved.thinking } : {}),
                bypassOrchestrator: resolved.bypassOrchestrator,
              })
            : this.repos.subAgents.getById(existing.id)) ?? existing;
        this.journal.append({
          type: "subagent.updated",
          projectId: updated.projectId,
          subAgentId: updated.id,
          payload: { subAgent: updated },
        });
        const profile = resolved
          ? resolved.roleProfile
            ? {
                ...roleProfileToAgentProfileDTO(resolved.roleProfile),
                toolPolicy: resolved.toolPolicy,
              }
            : resolved.legacyAgentProfile
          : null;
        return { subAgent: updated, profile };
      },

      // ---- Wave 2 N-P0-2 & N-P0-3: Durable Collaboration Bus & Cross-Host Federation ----
      "bus.createRun": (params) => ({
        run: this.collabBus.createRun(params),
      }),
      "bus.listRuns": (params) => ({
        runs: this.collabBus.listRuns(params),
      }),
      "bus.claimGeneration": (params) => this.collabBus.claimRunGeneration(params.runId),
      "bus.dispatch": (params, ctx) => this.collabBus.createDispatch(params, ctx.principal),
      "bus.listDispatches": (params) => ({
        dispatches: this.collabBus.listDispatches(params.runId),
      }),
      "bus.completeDispatch": async (params) => {
        const res = this.collabBus.completeDispatch(params);
        if (res.unlockedDispatchIds.length > 0) {
          await this.collabBus.launchUnlockedDispatches(res.unlockedDispatchIds);
        }
        return res;
      },
      "bus.failDispatch": (params) => this.collabBus.failDispatch(params),
      "bus.checkDeliveries": (params) => ({
        deliveries: this.collabBus.checkDeliveries(params),
      }),
      "bus.ackDelivery": (params) => ({
        delivery: this.collabBus.ackDelivery(params),
      }),
      "bus.drainIdleEdge": (params) =>
        this.collabBus.drainIdleEdgePointers(params.recipientSlotId, params.isRecipientIdle),
      "bus.askQuestion": (params) => this.collabBus.askQuestion(params),
      "bus.answerQuestion": (params) => ({
        question: this.collabBus.answerQuestion(params),
      }),
      "bus.resumeQuestion": (params) => this.collabBus.resumeQuestion(params.messageId),
      "bus.federationReceive": async (params) => {
        // R2-P0-07: Enforce maximum 1 federation hop to prevent cross-host ping-pong loops!
        if ((params.hopCount ?? 0) > 1) {
          throw new AnnaRpcError(
            "FORBIDDEN",
            `Federation hop limit exceeded (hopCount=${params.hopCount})`,
            JSON_RPC_ERRORS.FORBIDDEN,
            { code: "MAX_FEDERATION_HOPS_EXCEEDED" },
          );
        }
        // P0-11: STRICT projectId resolution — NEVER silently fall back to `projects[0]`!
        const targetProject = this.repos.projects.getById(params.projectId);
        if (!targetProject) {
          throw new AnnaRpcError(
            "NOT_FOUND",
            `Federated target project not found on this host: ${params.projectId}`,
            JSON_RPC_ERRORS.NOT_FOUND,
          );
        }
        const profile = params.profileId
          ? resolveUnifiedRoleOrProfile(this.repos, params.profileId)
          : null;
        const gitReady = await isProjectGitReady(targetProject.rootPath).catch(() => false);
        const isolationMode =
          profile?.isolationMode === "direct"
            ? "direct"
            : gitReady
              ? "worktree"
              : "direct";
        const sa = await this.lifecycleService.spawnSubAgent({
          projectId: targetProject.id,
          taskTitle: params.taskTitle,
          specMd: params.promptMd,
          ...(profile
            ? {
                ...(profile.roleId ? { roleId: profile.roleId } : {}),
                profileId: params.profileId ?? profile.id,
              }
            : {}),
          isolationMode,
          autoStart: true,
        });
        const remoteSubAgentId = sa.id;
        this.journal.append({
          type: "bus.federationUpdated",
          projectId: targetProject.id,
          subAgentId: remoteSubAgentId,
          payload: {
            logicalAddress: params.logicalAddress,
            seq: 1,
            remoteStatus: "accepted",
            sourceHostId: params.sourceHostId,
            remoteSubAgentId,
          },
        });
        return {
          accepted: true,
          logicalAddress: params.logicalAddress,
          ackSeq: 1,
          remoteSubAgentId,
        };
      },
      "bus.federationSyncAck": (params) => this.collabBus.syncFederationAck(params),
      "bus.listFederations": (params) => ({
        federations: this.collabBus.listFederations(params.runId),
      }),

      // ---- Wave 2 O-P1-1: Multi-Client Presence Routing & Offline Push ----
      "client.presence": (params, ctx) => ({
        presence: this.presenceRouter.updatePresence({
          clientId: ctx.clientId,
          deviceId: ctx.principal?.deviceId ?? null,
          deviceType: params.deviceType,
          appVisible: params.appVisible,
          focusedScope: params.focusedScope ?? null,
          lastActivityAtMs: params.lastActivityAtMs,
        }),
      }),
      "client.registerPushToken": (params, ctx) => ({
        registration: this.presenceRouter.registerPushToken({
          ...params,
          callerDeviceId: ctx.principal?.deviceId,
          callerIsLocalOwner: ctx.principal?.role === "local_owner",
        }),
      }),
      "client.unregisterPushToken": (params, ctx) => ({
        removed: this.presenceRouter.unregisterPushToken(params.endpointOrToken, {
          callerDeviceId: ctx.principal?.deviceId,
          callerIsLocalOwner: ctx.principal?.role === "local_owner",
        }),
      }),
      "client.presenceStatus": () => this.presenceRouter.getStatus(),

      // ---- Wave 3 N-P1-1 & N-P1-2: Git Forge & Live Skill Guide ----
      "forge.createPr": (params) => this.gitForge.createPr(params),
      "forge.getCiStatus": (params) => this.gitForge.getCiStatus(params),
      "forge.checkoutPr": (params) => this.gitForge.checkoutPr(params),
      "forge.safeArchiveMergedPr": (params) => this.gitForge.safeArchiveMergedPr(params),
      "skill.getGuide": (params) => {
        const guide = resolveLiveSkillGuide(params.slug, {
          stub: params.stub,
          daemonVersion: this.version,
        });
        if (!guide) {
          throw new AnnaRpcError("NOT_FOUND", `Live skill guide not found: ${params.slug}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        return guide;
      },

      // ---- Wave 3 O-P1-2 / O-P1-3 / N-P1-3 ----
      "cli.scanExternalSessions": (params) => {
        const existingSids = new Set<string>();
        for (const sa of this.repos.subAgents.list({ includeArchived: true })) {
          if (sa.externalSid) existingSids.add(sa.externalSid);
        }
        return {
          sessions: scanExternalCliSessions({
            cliDriver: params.cliDriver,
            existingExternalSids: existingSids,
            limit: params.limit,
          }),
        };
      },
      "cli.importExternalSession": async (params) => {
        if (!isValidExternalSessionId(params.externalSid)) {
          throw new AnnaRpcError(
            "INVALID_PARAMS",
            `Invalid externalSid '${params.externalSid}': must not start with '-' and must match safe session ID characters`,
            JSON_RPC_ERRORS.INVALID_PARAMS,
          );
        }
        const project = this.repos.projects.getById(params.projectId);
        if (!project) {
          throw new AnnaRpcError("NOT_FOUND", `Project not found: ${params.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
        }
        // P1-12: Prevent duplicate import of the same external session ID
        const duplicate = this.repos.subAgents
          .list({ includeArchived: false })
          .find((w) => w.externalSid === params.externalSid && w.cliDriver === params.cliDriver);
        if (duplicate) {
          throw new AnnaRpcError(
            "CONFLICT",
            `External session '${params.externalSid}' is already imported as Worker '${duplicate.code}' (${duplicate.id})`,
            JSON_RPC_ERRORS.CONFLICT,
          );
        }
        const sa = await this.lifecycleService.spawnSubAgent({
          projectId: project.id,
          code: params.code,
          taskTitle: params.title?.trim() || `导入 ${params.cliDriver} 会话 (${params.externalSid.slice(0, 8)})`,
          cliDriver: params.cliDriver,
          isolationMode: "direct",
          autoStart: false,
        });
        this.repos.subAgents.setExternalSid(sa.id, params.externalSid, params.cliDriver);
        const bound = this.repos.subAgents.getById(sa.id) ?? sa;
        this.journal.append({
          type: "subagent.updated",
          projectId: bound.projectId,
          subAgentId: bound.id,
          payload: { subAgent: bound },
        });
        return { subAgent: bound, imported: true };
      },
      "cli.probeEndpoint": (params, ctx) =>
        probeCustomEndpoint({
          ...params,
          allowPrivateHosts:
            ctx.principal?.role === "local_owner" &&
            this.repos.settings.getFullSettings().allowPrivateEndpointProbe === true,
        }),
      "terminal.reportHookState": (params) => ({
        hookState: this.terminalAgentHooks.reportState(params),
      }),
      "terminal.listHookStates": () => ({
        states: this.terminalAgentHooks.listStates(),
      }),
      "deliverable.precheck": (params) => {
        const allowedRoots = [
          this.paths.annaHome,
          ...this.repos.projects.list(true).map((p) => p.rootPath),
        ];
        return {
          precheck: runDeliverablePrecheck({
            path: params.path,
            purpose: params.purpose,
            baseDir: params.baseDir,
            allowedRoots,
          }),
        };
      },
      "diagnostics.exportBundle": (params) =>
        this.diagnosticsService.exportRedactedBundle({
          includeRecentLogs: Boolean(params?.includeRecentLogs),
        }),
      "diagnostics.eventLoopLag": () => this.diagnosticsService.getEventLoopLagSnapshot(),
      "plugin.v2.register": (params) => this.pluginV2Runtime.registerPlugin(params),
      "plugin.v2.approveConsent": (params) =>
        this.pluginV2Runtime.approveConsent(params.canonicalId, params.fingerprint),
      "plugin.v2.listTools": () => ({ tools: this.pluginV2Runtime.listActiveTools() }),
      "plugin.v2.invokeTool": (params) => this.pluginV2Runtime.invokeTool(params),
      "plugin.v2.listEvents": (params) => ({
        canonicalId: params.canonicalId,
        events: this.pluginV2Runtime.listDeliveredEvents(params.canonicalId, params.limit),
      }),
    };
  }

  private resolveKnownModelsForCliSync(
    cli: CliDriverId,
    settingsCatalog?: Record<string, ModelCatalogChoiceEntry[]> | null,
  ): ModelCatalogChoiceEntry[] {
    const configured = settingsCatalog?.[cli];
    if (Array.isArray(configured) && configured.length > 0) {
      return configured;
    }
    if (this.driverFactory.hasDriverOverride(cli)) {
      return [];
    }
    const instant = this.cliRegistry.listInstant().find((item) => item.id === cli);
    return instant?.models ?? [];
  }
}
