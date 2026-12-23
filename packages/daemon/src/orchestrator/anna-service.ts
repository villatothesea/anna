import { join } from "node:path";
import type {
  AnnaFeatureFlags,
  MessageDTO,
  PluginSidechatContext,
  WorkerLastErrorDTO,
  WorkspaceSnapshotDTO,
} from "@anna/shared";
import {
  clampSidechatContext,
  computeTurnTotalContextTokens,
  evaluateAutoWakeExpandPolicy,
  extractExplicitUserNotification,
  extractFinalDeliveryMarker,
  filterSafeCustomToolEnv,
  formatSidechatPromptBlock,
  resolveContextWindowTokens,
} from "@anna/shared";
import type { AnnaPaths } from "../config/paths.ts";
import type { CliSupplyRegistry } from "../cli-supply/registry.ts";
import { autoBindInitialDefaultsFromSupply } from "../cli-supply/cli-install-service.ts";
import type { SkillsService } from "../cli-supply/skills-service.ts";
import type { CustomToolsService } from "../tools/custom-tools-service.ts";
import type { TaskCardService } from "./task-card-service.ts";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import { assertCliProviderEnabled, type DriverFactory } from "../harness/driver-factory.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import { buildAnnaGlobalStateUpdate, buildAnnaGlobalSystemPrompt } from "../harness/prompt-builder.ts";
import { globalMemorySnapshotCache } from "../harness/memory-snapshot.ts";
import { sharedMemoryPackAssembler } from "../harness/memory-pack.ts";
import type { MemoryV2Service } from "./memory-v2-service.ts";
import type { ModelCooldownLedger } from "./model-cooldown-ledger.ts";
import {
  buildCliSwitchHandoffPreamble,
  buildRecentConversationHandoff,
  mcpLeaseFactory,
  resolveResumableSid,
} from "./continuity.ts";
import type { McpGateway } from "../mcp/mcp-gateway.ts";
import { mergeExtraMcpServers } from "../mcp/external-mcp-service.ts";
import type { FrameCoalescer } from "../server/frame-coalescer.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";
import type { CircuitBreaker } from "./circuit-breaker.ts";
import type { ProjectService } from "./project-service.ts";
import { selectTurnModel } from "../harness/model-selection.ts";
import type { AgentTraceService } from "./agent-trace-service.ts";
import { filterUserVisibleQueues } from "../db/repos/chat-queue.repo.ts";
import { resolveTurnReply, wasDaemonShutdown, wasSteered, wasUserStopped } from "./chat-queue.ts";
import {
  hydrateChatQueuesAttachments,
  hydrateMessageAttachments,
} from "./attachment-helpers.ts";
import {
  detectNetworkDisconnectFromError,
  detectNetworkDisconnectFromTurnResult,
  type NetworkRecoveryManager,
} from "./network-recovery.ts";
import { classifyWorkerErrorText } from "./worker-execution-monitor.ts";

export interface AnnaServiceDeps {
  paths: AnnaPaths;
  sqlite: AnnaSqlite;
  repos: Repositories;
  journal: EventJournal;
  cliRegistry: CliSupplyRegistry;
  skillsService?: SkillsService;
  taskCardService?: TaskCardService;
  driverFactory: DriverFactory;
  processRegistry: ProcessTreeRegistry;
  mcpGateway: McpGateway;
  coalescer: FrameCoalescer;
  breaker: CircuitBreaker;
  projectService: ProjectService;
  getHttpUrl: () => string;
  getAuthToken?: () => string;
  registerAbortController: (key: string, ctrl: AbortController) => void;
  clearAbortController: (key: string, ctrl: AbortController) => void;
  markTurnReplying?: (key: string, ctrl: AbortController) => void;
  clearTurnReplying?: (key: string, ctrl: AbortController) => void;
  markTurnSettling?: (key: string, ctrl: AbortController) => void;
  registerForceCancel?: (key: string, fn: () => void) => () => void;
  /** Live execution trace / audit trail recorder (optional: absent → no trace). */
  traces?: AgentTraceService;
  /** Automatic network-outage recovery manager (#17). */
  networkRecovery?: NetworkRecoveryManager;
  /** Optional declarative custom CLI tool registry for safe child-process env injection. */
  customToolsService?: CustomToolsService;
  /** C-266 Memory V2: L0 Constitution freeze + dynamic tail `<memory_pack>` assembler. */
  memoryV2Service?: MemoryV2Service;
  /** C-266 Orchestration V2: Active runtime 429 model cooldown ledger. */
  modelCooldownLedger?: ModelCooldownLedger;
  /** Feature flags gating V2 prompt hints, memory pack, and probe logging. */
  featureFlags?: AnnaFeatureFlags;
}

function formatThinkingLabel(level: string | null | undefined): string {
  switch (level) {
    case "off":
      return "Off";
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
    case "extra":
      return "Extra";
    default:
      return "";
  }
}

const READ_ONLY_ANNA_TOOL_RE =
  /\banna_(?:inspect_worker|inspect_subagent|read_project_context|list_projects_overview|list_models|list_schedules|list_profiles|search_global_memory)\b/i;

function hasMutatingAutoWakeToolCall(
  traceSteps: ReadonlyArray<{ kind: string; status?: string; toolName?: string; title?: string; args?: string }>,
): boolean {
  return traceSteps.some((s) => {
    if (s.kind !== "tool" || s.status === "error") return false;
    const name = s.toolName ?? s.title ?? "";
    if (!name) return false;
    if (READ_ONLY_ANNA_TOOL_RE.test(name)) return false;
    if (/\banna_manage_(?:deliverables|bookmarks|release|skills)\b/i.test(name)) {
      const argsStr = typeof s.args === "string" ? s.args : "";
      if (/"action"\s*:\s*"(?:list|preview|sniff)"/i.test(argsStr)) return false;
    }
    return true;
  });
}

function buildInterruptedAutoWakeActionSummary(
  traceSteps: ReadonlyArray<{ kind: string; status?: string; toolName?: string; title?: string }>,
  cardCodes: readonly string[],
  reason: "steer" | "user",
): string {
  const toolNames = Array.from(
    new Set(
      traceSteps
        .filter((s) => s.kind === "tool")
        .map((s) => (s.toolName ?? s.title ?? "").trim())
        .filter(Boolean),
    ),
  ).slice(0, 6);
  const cardPrefix = cardCodes.length > 0 ? `[${cardCodes.slice(0, 3).join(", ")}] ` : "";
  const reasonLabel = reason === "steer" ? "插话打断" : "用户停止";
  if (toolNames.length > 0) {
    return `${cardPrefix}后台验收已执行 ${toolNames.join(" / ")}，生成完整摘要前被${reasonLabel}。`;
  }
  return `${cardPrefix}后台验收已中断（${reasonLabel}）。`;
}

function buildAutoWakeCollapsedSummary(
  replyText: string,
  traceSteps: ReadonlyArray<{ kind: string; toolName?: string; title?: string; result?: string }>,
  cardCodes?: readonly string[],
): string {
  const cleanedFirstLine = replyText
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^#+\s*/, "")
        .replace(/^>\s*/, "")
        .replace(/^[-*+]\s+/, "")
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/`/g, "")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/~~([^~]+)~~/g, "$1")
        .replace(/\*\*/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .find((l) => l.length > 0) ?? "";
  const clippedFirst =
    cleanedFirstLine.length > 72 ? `${cleanedFirstLine.slice(0, 71).trimEnd()}…` : cleanedFirstLine;
  const merged = traceSteps.some(
    (s) => s.kind === "tool" && /anna_trigger_merge/i.test(s.toolName ?? s.title ?? ""),
  );
  const cardTag = cardCodes && cardCodes.length > 0 ? cardCodes.slice(0, 3).join(", ") : "";
  if (clippedFirst) {
    if (cardTag && !clippedFirst.includes(cardTag)) {
      const prefix = merged ? `后台验收 · 已合入 ${cardTag} · ` : `后台验收 · ${cardTag} · `;
      const budget = Math.max(20, 88 - prefix.length);
      return `${prefix}${clippedFirst.length > budget ? `${clippedFirst.slice(0, budget - 1).trimEnd()}…` : clippedFirst}`;
    }
    return clippedFirst.startsWith("后台验收") ? clippedFirst : `后台验收 · ${clippedFirst}`;
  }
  if (cardTag) {
    return merged ? `后台验收 · 已合入 ${cardTag}` : `后台验收 · 已处理 ${cardTag}`;
  }
  return "后台验收 · 已完成核验处理";
}

/**
 * Strips heavy `meta.trace` step arrays from `system.hello` `recentAnnaMessages` (~90 KB)
 * while preserving `traceTurnId` and compact counts (`traceStepCount` / `traceToolCount`) so
 * the desktop collapsed process row renders accurately and lazy-loads steps via `audit.list` on expand.
 */
export function stripSnapshotMessageTrace(msg: MessageDTO): MessageDTO {
  if (!msg.meta || !("trace" in msg.meta)) return msg;
  const { trace, ...restMeta } = msg.meta;
  if (Array.isArray(trace) && trace.length > 0) {
    let toolCount = 0;
    for (const item of trace) {
      if (item && typeof item === "object" && (item as { kind?: unknown }).kind === "tool") {
        toolCount += 1;
      }
    }
    return {
      ...msg,
      meta: {
        ...restMeta,
        traceStepCount: trace.length,
        traceToolCount: toolCount,
      },
    };
  }
  return { ...msg, meta: restMeta };
}

export class AnnaService {
  private readonly deps: AnnaServiceDeps;

  constructor(deps: AnnaServiceDeps) {
    this.deps = deps;
  }

  public async buildWorkspaceSnapshot(): Promise<WorkspaceSnapshotDTO> {
    // Zero-CLI-blocking cold boot: read in-memory / disk-cached / PATH-only supply synchronously
    // instead of stalling `system.hello` behind multi-second CLI subprocess probes.
    const cliSupply =
      typeof this.deps.cliRegistry.listInstant === "function"
        ? this.deps.cliRegistry.listInstant()
        : await this.deps.cliRegistry.list();
    autoBindInitialDefaultsFromSupply(this.deps.repos, cliSupply);
    const systemState = this.deps.repos.settings.get();
    const settings = this.deps.repos.settings.getFullSettings();
    const cliAccounts = {
      claude: this.deps.repos.cliAccounts.listByDriver("claude"),
      antigravity: this.deps.repos.cliAccounts.listByDriver("antigravity"),
      codex: this.deps.repos.cliAccounts.listByDriver("codex"),
      opencode: this.deps.repos.cliAccounts.listByDriver("opencode"),
    };
    const globalMemory = this.deps.repos.memory.listGlobalActive();
    const botGroups = this.deps.repos.botGroups.list();
    // M-3: Omit archived/merged historical subAgents from system.hello (desktop loads archived on demand via RPC)
    const projects = this.deps.projectService.listProjects(true, {
      includeHistoricalSubAgents: false,
    });
    const pendingDecisions = this.deps.repos.decisions.listPending();
    const authToken = this.deps.getAuthToken?.();
    const urlCtx = authToken ? { httpUrl: this.deps.getHttpUrl(), authToken } : undefined;
    const uploadsDir = this.deps.paths.uploadsDir;

    const { messages: rawRecentAnnaMessages } = this.deps.repos.messages.listHistory({
      channel: "anna",
      limit: 50,
    });
    const recentAnnaMessages = rawRecentAnnaMessages.map((m) =>
      stripSnapshotMessageTrace(hydrateMessageAttachments(m, uploadsDir, urlCtx)),
    );
    const hooks = this.deps.repos.hooks.list();
    const schedules = this.deps.repos.schedules.list();
    const calendarEvents = this.deps.repos.calendar.list();
    const deliverables = this.deps.repos.deliverables.list({ status: "all" });
    // Bounded snapshot: all active/unreleased cards + newest 30 archived/released cards
    // (older history loads on demand via `taskCard.list`).
    const taskCards = this.deps.taskCardService
      ? this.deps.taskCardService.listCardsForSnapshot(30)
      : this.deps.repos.taskCards.listForSnapshot(30);
    const releases = this.deps.repos.releases.list({ limit: 50 });
    const skills = this.deps.skillsService ? this.deps.skillsService.list() : [];
    const roleProfiles = this.deps.repos.roleProfiles.list();
    const roleGroups = this.deps.repos.roleProfiles.listGroups();
    // Pending running-turn queues (only user-visible human messages; internal system callbacks
    // such as `subagent_autowake` stay in SQLite for background drain without polluting the UI strip).
    const chatQueues = hydrateChatQueuesAttachments(
      filterUserVisibleQueues(this.deps.repos.chatQueue.listAll()),
      uploadsDir,
      urlCtx,
    );

    const activeStreams = this.deps.coalescer.getActiveStreams();

    return {
      chatQueues,
      ...(activeStreams.length > 0 ? { activeStreams } : {}),
      systemState,
      settings,
      ...(this.deps.featureFlags ? { featureFlags: this.deps.featureFlags } : {}),
      modelCooldowns: this.deps.modelCooldownLedger ? this.deps.modelCooldownLedger.listActive() : [],
      cliSupply,
      cliAccounts,
      globalMemory,
      botGroups,
      projects,
      pendingDecisions,
      recentAnnaMessages,
      hooks,
      schedules,
      calendarEvents,
      deliverables,
      taskCards,
      releases,
      skills,
      roleProfiles,
      roleGroups,
    };
  }

  public async runAnnaTurn(input: {
    prompt: string;
    turnId: string;
    sessionMode?: "fresh" | "reuse";
    isRecoveryResume?: boolean;
    focusedProjectId?: string | null;
    sidechatContext?: PluginSidechatContext;
    autoWakeContext?: {
      backgroundAutoWake: boolean;
      hasAnomaly: boolean;
      cardCodes?: string[];
      projectIds?: string[];
      /**
       * Invoked when a background Auto-Wake turn is force-steered before producing substantive
       * reply text or mutating tool side effects. Returns true if re-queued for deferred replay.
       */
      onInterruptedZeroProgress?: () => boolean;
    };
  }): Promise<string> {
    const isBackgroundAutoWakeTurn = input.autoWakeContext?.backgroundAutoWake === true;
    const autoWakeHasAnomaly = input.autoWakeContext?.hasAnomaly === true;
    const autoWakeCardCodes = input.autoWakeContext?.cardCodes ?? [];
    const autoWakeProjectIds = input.autoWakeContext?.projectIds ?? [];
    const state = this.deps.repos.settings.get();
    const fullSettings = this.deps.repos.settings.getFullSettings();
    const cli = state.annaCliDriver;
    assertCliProviderEnabled(cli, fullSettings.providerConfigs);
    this.deps.breaker.assertNotTripped(undefined, cli);
    const suppressBackgroundStream =
      isBackgroundAutoWakeTurn && !autoWakeHasAnomaly && fullSettings.showProcessInChat !== true;
    const isFreshSession = input.sessionMode === "fresh";
    const abortKey = "anna:global";
    const abortCtrl = new AbortController();
    // Register the controller synchronously BEFORE any `await` (e.g. `resolveDriver`) so concurrent
    // steers never land in a pre-register gap and poison the next turn via `abortOnRegister`.
    this.deps.registerAbortController(abortKey, abortCtrl);
    this.deps.repos.settings.setAnnaStatus("running");

    const binding = this.deps.repos.settings.getAnnaSidBinding();
    const pendingHandoff = isFreshSession
      ? null
      : this.deps.repos.settings.getAnnaPendingCliHandoff();
    const sidRes = pendingHandoff
      ? { externalSid: null, cliSwitched: true }
      : resolveResumableSid(binding.sid, binding.cli, cli);
    if (!isFreshSession) {
      this.deps.repos.recovery.recordTurnStart({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        turnId: input.turnId,
        originalPrompt: input.prompt,
        externalSid: sidRes.externalSid,
        worktreePath: null,
        isRecoveryResume: input.isRecoveryResume,
      });
    }

    let mcpSessionToken: string | null = null;
    let trace: ReturnType<NonNullable<AnnaServiceDeps["traces"]>["startTurn"]> | undefined;
    let sidExternalForCatch: string | null = sidRes.externalSid;
    try {
      const { driver, executablePath } = await this.deps.driverFactory.resolveDriver(
        state.annaCliDriver,
      );

      const mcpSession = this.deps.mcpGateway.issueSessionToken({ roleScope: "anna" });
      mcpSessionToken = mcpSession.token;
      const mcpUrl = `${this.deps.getHttpUrl()}/mcp?st=${encodeURIComponent(mcpSession.token)}`;

      const strictMemoryInjectionGuard = fullSettings.strictMemoryInjectionGuard !== false;
      const liveGlobalMemory = this.deps.memoryV2Service
        ? this.deps.memoryV2Service.listL0AsGlobalMemoryItems(Date.now(), {
            strictMemoryInjectionGuard,
          })
        : this.deps.repos.memory.listGlobalActive();
      const resolvedMemory = globalMemorySnapshotCache.resolveForTurn({
        scopeKey: `${cli}:anna:global`,
        sessionId: isFreshSession ? null : sidRes.externalSid,
        isFreshSession,
        liveMemory: liveGlobalMemory,
        liveVersion: state.globalMemoryVersion,
      });
      const projects = this.deps.projectService.listProjects(false);
      // STABLE system prompt (only L0 constitution <= 8 frozen at session start for KV-Cache) +
      // dynamic tail <memory_pack> (L1 domain + L2 focused project + L3 recall, SHA-256 deduped) +
      // tail <memory_delta> + VOLATILE <state_update>.
      const systemPrompt = buildAnnaGlobalSystemPrompt({
        globalMemory: resolvedMemory.prefixMemory,
        userName: this.deps.repos.settings.getUserName(),
        featureFlags: this.deps.featureFlags,
      });
      const focusedProjectRec = input.focusedProjectId
        ? this.deps.repos.projects.getById(input.focusedProjectId)
        : null;
      const l0Chars = resolvedMemory.prefixMemory.reduce((acc, m) => acc + m.content.length, 0);
      const assembledMemoryPack = this.deps.memoryV2Service
        ? sharedMemoryPackAssembler.assembleForTurn({
            memoryV2: this.deps.memoryV2Service,
            scopeKey: `${cli}:anna:global`,
            sessionId: isFreshSession ? null : sidRes.externalSid,
            isFreshSession,
            focusedProject: focusedProjectRec
              ? {
                  id: focusedProjectRec.id,
                  name: focusedProjectRec.name,
                  slug: focusedProjectRec.slug,
                  botKind: focusedProjectRec.botKind,
                  description: focusedProjectRec.description,
                }
              : null,
            userPrompt: input.prompt,
            l0Chars,
            strictMemoryInjectionGuard,
            probeEnabled: this.deps.featureFlags?.v2Probe,
          })
        : null;
      const stateBlock = buildAnnaGlobalStateUpdate({
        focusedProjectId: input.focusedProjectId ?? null,
        projectsSummary: projects.map((p) => {
          const activeWorkers = p.subAgents
            .filter(
              (a) =>
                a.archivedAt == null &&
                !a.merged &&
                !["ok", "discarded", "archived", "pending_gc"].includes(a.status),
            )
            .map((a) => ({
              id: a.id,
              code: a.code,
              activeCardCode: this.deps.repos.taskCards.findActiveBySubAgent(a.id)?.code ?? null,
              isolationMode: a.isolationMode ?? "worktree",
              status: a.status,
              diffAdd: a.diffAdd,
              diffDel: a.diffDel,
              verifyPassed: a.verifyPassed,
              checklistDone: (a.checklist ?? []).filter((c) => !c.archived && c.status === "done").length,
              checklistTotal: (a.checklist ?? []).filter((c) => !c.archived).length,
              taskTitle: a.taskTitle,
            }));
          const syncChannels = p.releaseSync?.channels ?? [];
          const releaseSyncSummary =
            syncChannels.length > 0 &&
            syncChannels.some((ch) => ch.state === "behind" || ch.state === "packaging" || ch.behindCards > 0)
              ? syncChannels
                  .slice(0, 4)
                  .map((ch) => {
                    const ver = ch.version ? `@${ch.version}` : "";
                    if (ch.state === "behind") return `${ch.id}${ver}:behind(${ch.behindCards})`;
                    if (ch.state === "packaging") return `${ch.id}${ver}:packaging`;
                    if (ch.state === "never_released") return `${ch.id}:unreleased(${ch.behindCards})`;
                    return `${ch.id}${ver}:ok`;
                  })
                  .join(",")
              : undefined;
          return {
            id: p.id,
            name: p.name,
            branch: p.integrationBranch,
            pendingDecisionsCount: p.pendingDecisionsCount,
            subAgentsCount: activeWorkers.length,
            costSpentUsd: p.costSpentUsd,
            activeWorkers,
            unreleasedCardsCount: this.deps.repos.taskCards.countByProjectAndStatus(p.id, ["merged_unreleased"]),
            todoCardsCount: this.deps.repos.taskCards.countByProjectAndStatus(p.id, ["todo"]),
            ...(releaseSyncSummary ? { releaseSyncSummary } : {}),
          };
        }),
        pendingDecisionsTotal: this.deps.repos.decisions.listPending().length,
      });

      const senderName = "ANNA";

      const model = selectTurnModel(cli, {
        cli: state.annaBotSettings.cli,
        modelId: state.annaBotSettings.modelId,
        thinking: state.annaBotSettings.thinking,
        workMode: state.annaBotSettings.workMode,
      });
      // Continuity: only hand the sid to the CLI that produced it; bridge a switch / failed resume with
      // a capped handoff that drivers inject ONLY when they really start a new session.
      // A-15: Lazy preamble construction — only build when hot-switching CLI or when an existing
      // session ID might need resume-failure fallback. Brand-new / fresh sessions get `undefined`.
      const newSessionPreamble = isFreshSession
        ? undefined
        : pendingHandoff
          ? buildCliSwitchHandoffPreamble({
              handoff: pendingHandoff,
              checkpoint: null,
              messages: this.deps.repos.messages.listHistory({ channel: "anna", limit: 24 }).messages,
              currentPrompt: input.prompt,
              assistantKinds: ["anna"],
            })
          : buildRecentConversationHandoff(
              this.deps.repos.messages.listHistory({ channel: "anna", limit: 12 }).messages,
              { currentPrompt: input.prompt, assistantKinds: ["anna"] },
            );
      if (!isFreshSession && state.annaLastError) {
        this.deps.repos.settings.setAnnaLastError(null, null);
      }
      const turnStartedAt = Date.now();
      trace = this.deps.traces?.startTurn({
        turnId: input.turnId,
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli,
        modelId: model.modelId ?? null,
      });
      const matchedExternalMcps =
        this.deps.repos.externalMcpServers?.listMatchingForTarget({
          subAgentId: "anna",
        }) ?? [];
      const extraMcpServers = mergeExtraMcpServers([], matchedExternalMcps);
      const replySegments: string[] = [];
      let currentReplySegment = "";
      let markedReplying = false;
      const flushReplySegment = () => {
        if (currentReplySegment.trim()) replySegments.push(currentReplySegment);
        currentReplySegment = "";
      };
      const safeSidechat = input.sidechatContext
        ? clampSidechatContext(input.sidechatContext)
        : null;
      const sidechatBlock = safeSidechat ? formatSidechatPromptBlock(safeSidechat) : "";
      const turnPrompt = sidechatBlock ? `${input.prompt}\n\n${sidechatBlock}` : input.prompt;
      const result = await driver.runTurn({
        cli: state.annaCliDriver,
        executablePath,
        cwd: this.deps.paths.globalSandboxDir,
        prompt: turnPrompt,
        systemPrompt: state.annaBotSettings.systemPrompt
          ? `${state.annaBotSettings.systemPrompt}\n\n${systemPrompt}`
          : systemPrompt,
        permissionMode: state.annaBotSettings.permissionMode ?? state.permissionMode ?? "bypass",
        ...model,
        cliPricing: fullSettings.cliPricing,
        externalSid: isFreshSession ? null : sidRes.externalSid,
        mcpUrl,
        mcpSessionToken: mcpSession.token,
        requireMcpHandshake:
          state.annaCliDriver === "antigravity" &&
          process.env.ANNA_AGY_USE_PRINT !== "1" &&
          !executablePath.startsWith("fixture:"),
        verifyMcpConnected: () =>
          Boolean((this.deps.mcpGateway.getSession(mcpSession.token)?.requestsCount ?? 0) > 0),
        ...(extraMcpServers.length > 0 ? { extraMcpServers } : {}),
        stateUpdate: stateBlock,
        ...(resolvedMemory.memoryDeltaBlock ? { memoryDelta: resolvedMemory.memoryDeltaBlock } : {}),
        ...(assembledMemoryPack?.block ? { memoryPack: assembledMemoryPack.block } : {}),
        ...(assembledMemoryPack?.rawBlock
          ? { freshSessionMemoryPack: assembledMemoryPack.rawBlock }
          : {}),
        ...(newSessionPreamble ? { newSessionPreamble } : {}),
        // Persistent conversation → warm session pool + per-session state hashes (never for "fresh").
        ...(isFreshSession
          ? {}
          : {
              sessionScopeKey: abortKey,
              mcpSessionLease: mcpLeaseFactory(this.deps.mcpGateway, { roleScope: "anna" }),
            }),
        env: {
          ...WINDOWS_BASE_AGENT_ENV,
          ...filterSafeCustomToolEnv(this.deps.customToolsService?.getInjectedEnv() ?? {}),
          ANNA_HOME: this.deps.paths.annaHome,
          ANNA_ENDPOINT_SCRIPT: this.deps.paths.endpointCmdPath,
          ANNA_BASE_URL: this.deps.getHttpUrl(),
          ANNA_ROLE: "global",
        },
        rawLogPath: join(this.deps.paths.logsDir, "anna-global.jsonl"),
        processGuardKey: abortKey,
        paths: this.deps.paths,
        processRegistry: this.deps.processRegistry,
        signal: abortCtrl.signal,
        ...(this.deps.registerForceCancel
          ? { registerForceCancel: (fn: () => void) => this.deps.registerForceCancel!(abortKey, fn) }
          : {}),
        onEvent: (ev) => {
          if (ev.type === "session_id" && !isFreshSession) {
            this.deps.repos.settings.setAnnaExternalSid(ev.sessionId, cli);
            this.deps.repos.recovery.updateExternalSid("anna:global", ev.sessionId);
          } else if (ev.type === "delta") {
            currentReplySegment += ev.text;
            if (ev.text.trim().length > 0) {
              this.deps.markTurnReplying?.(abortKey, abortCtrl);
              if (!markedReplying) {
                markedReplying = true;
                if (!isFreshSession) {
                  this.deps.repos.recovery.markReplying("anna:global", input.turnId);
                }
              }
            }
            if (!suppressBackgroundStream) {
              this.deps.coalescer.pushChatDelta({
                channel: "anna",
                turnId: input.turnId,
                senderName,
                textDelta: ev.text,
              });
            }
          } else if (ev.type === "trace") {
            if (ev.item.kind === "tool") {
              if (ev.item.status === "running") {
                this.deps.clearTurnReplying?.(abortKey, abortCtrl);
              }
              flushReplySegment();
            }
            trace?.record(ev.item);
          }
        },
      });

      // CLI execution is finished; mark turn settling immediately so any concurrent steer cannot
      // retroactively abort `abortCtrl` while we flush traces & persist the completed reply.
      this.deps.markTurnSettling?.(abortKey, abortCtrl);
      this.deps.coalescer.flushNow();
      const ctxTokens = computeTurnTotalContextTokens(result.usage);
      const ctxWindow = resolveContextWindowTokens({
        officialWindowTokens: result.usage?.contextWindow,
        configuredWindow: state.annaBotSettings.contextWindow,
      });
      const enrichedUsage =
        result.usage && ctxWindow !== null && !result.usage.contextWindow
          ? { ...result.usage, contextWindow: ctxWindow }
          : result.usage;
      const reportedModelId =
        result.effectiveModelId !== undefined
          ? result.effectiveModelId?.trim() || null
          : (model.modelId ?? null);
      const reportedThinking =
        result.effectiveThinkingLevel !== undefined
          ? (result.effectiveThinkingLevel ?? null)
          : (model.thinkingLevel ?? null);
      if (result.effectiveModelId !== undefined) {
        trace?.setModelId(reportedModelId);
      }
      trace?.setUsage(enrichedUsage);
      if (!isFreshSession && ctxTokens !== null && ctxTokens > 0) {
        this.deps.repos.settings.setAnnaContextUsage(ctxTokens, ctxWindow);
      }
      const turnFailed =
        !result.aborted &&
        !abortCtrl.signal.aborted &&
        (result.exitCode !== 0 || Boolean(result.streamError?.trim()));
      const turnStatus = result.aborted ? "aborted" : turnFailed ? "error" : "ok";
      trace?.end(turnStatus, {
        stopReason:
          result.stopReason ??
          (result.aborted ? "cancelled" : turnFailed ? "process_exit" : "end_turn"),
        exitCode: result.exitCode,
      });

      if (result.externalSid && !isFreshSession && !turnFailed) {
        this.deps.repos.settings.setAnnaExternalSid(result.externalSid, cli);
        this.deps.repos.recovery.updateExternalSid("anna:global", result.externalSid);
      }
      if (!isFreshSession && !result.aborted && !abortCtrl.signal.aborted && !turnFailed) {
        resolvedMemory.commit(result.externalSid ?? sidRes.externalSid);
        assembledMemoryPack?.commit(result.externalSid ?? sidRes.externalSid);
        if (pendingHandoff) {
          this.deps.repos.settings.setAnnaPendingCliHandoff(null);
        }
        this.deps.repos.settings.setAnnaLastError(null, null);
      }
      if (result.usedPreamble) {
        console.warn(
          `[annad] ANNA: new ${cli} session${sidRes.cliSwitched ? " after CLI switch" : ""} → recent_conversation_handoff injected`,
        );
      }

      // Daemon restart / shutdown interrupted this turn: preserve recovery_tasks row for next boot.
      if (wasDaemonShutdown(abortCtrl.signal)) {
        return "";
      }

      const netErr = !abortCtrl.signal.aborted ? detectNetworkDisconnectFromTurnResult(result) : null;
      if (netErr && this.deps.networkRecovery) {
        this.deps.networkRecovery.recordInterruption({
          conversationKey: "anna:global",
          channel: "anna",
          projectId: null,
          subAgentId: null,
          externalSid: result.externalSid ?? sidRes.externalSid ?? null,
          worktreePath: null,
          originalPrompt: input.prompt,
          errorReason: netErr,
        });
        return "";
      }

      if (turnFailed) {
        const rawErr =
          result.streamError?.trim() ||
          result.text.trim() ||
          `CLI ${cli} exited with code ${result.exitCode}`;
        const diag = classifyWorkerErrorText(rawErr);
        const lastError: WorkerLastErrorDTO = {
          category: diag?.category ?? "process_error",
          ...(diag?.code ? { code: diag.code } : {}),
          message: diag?.message ?? rawErr.slice(0, 260),
          ...(diag?.recoveryHint ? { recoveryHint: diag.recoveryHint } : {}),
          at: Date.now(),
          recoverable: diag?.recoverable ?? true,
        };
        if (!isFreshSession) {
          this.deps.repos.settings.setAnnaLastError(lastError, input.prompt);
          this.deps.repos.recovery.markFailed("anna:global", lastError.message, input.turnId);
        }
        const structuredErr = new Error(lastError.message) as Error & {
          annaLastError?: WorkerLastErrorDTO;
          failedPrompt?: string;
          cli?: string;
        };
        structuredErr.annaLastError = lastError;
        structuredErr.failedPrompt = input.prompt;
        structuredErr.cli = cli;
        throw structuredErr;
      }
      let markRecoveryCompletedInTx = false;
      if (!isFreshSession) {
        if (wasUserStopped(abortCtrl.signal)) {
          this.deps.repos.recovery.markCancelled("anna:global", { turnId: input.turnId });
        } else if (wasSteered(abortCtrl.signal)) {
          this.deps.repos.recovery.markCompleted("anna:global", input.turnId);
        } else if (!result.aborted && !abortCtrl.signal.aborted) {
          this.deps.networkRecovery?.markSessionHealthy("anna:global");
          markRecoveryCompletedInTx = true;
        } else {
          this.deps.repos.recovery.markCancelled("anna:global", { turnId: input.turnId });
        }
      } else if (!result.aborted && !abortCtrl.signal.aborted) {
        this.deps.networkRecovery?.markSessionHealthy("anna:global");
      }

      flushReplySegment();
      // A steer / user stop cut this turn short: keep the partial reply, marked as interrupted.
      const traceSteps = trace?.stepsSnapshot() ?? [];
      const steered = wasSteered(abortCtrl.signal);
      const userStopped = wasUserStopped(abortCtrl.signal);
      const rawResultText = result.text.trim();
      const hasMutatingTool = hasMutatingAutoWakeToolCall(traceSteps);
      const hasAnyTool = traceSteps.some((s) => s.kind === "tool");

      // Zero-side-effect force-steer interruption of an Auto-Wake turn:
      // re-queue behind the user's steer so acceptance is never silently dropped, and skip
      // persisting an empty placeholder bubble.
      if (
        isBackgroundAutoWakeTurn &&
        steered &&
        !rawResultText &&
        !hasMutatingTool &&
        input.autoWakeContext?.onInterruptedZeroProgress?.() === true
      ) {
        return "";
      }

      const interruptedFallbackText =
        isBackgroundAutoWakeTurn && (steered || userStopped) && !rawResultText && hasAnyTool
          ? buildInterruptedAutoWakeActionSummary(
              traceSteps,
              autoWakeCardCodes,
              steered ? "steer" : "user",
            )
          : result.text;
      const reply = resolveTurnReply({
        text: interruptedFallbackText,
        signal: abortCtrl.signal,
        meta: trace?.metaPatch() ?? null,
        steps: traceSteps,
        doneFallback: "(ANNA 已完成处理)",
        durationMs: Date.now() - turnStartedAt,
      });
      const segOpts = replySegments.length > 1 ? { segments: replySegments } : undefined;
      // Detect & strip explicit `[FINAL_DELIVERY]` closed-loop user delivery marker.
      const finalDeliveryMatch = extractFinalDeliveryMarker(reply.text, segOpts);
      const textAfterFinalMarker = finalDeliveryMatch.matched ? finalDeliveryMatch.text : reply.text;
      // Strip any accidental legacy `[NOTIFY_USER]` prefix for clean display, but NEVER use it as
      // a visibility gate (A-8: visibility is driven by anomaly / decision / release failure / final delivery).
      const cleanedLegacy = extractExplicitUserNotification(textAfterFinalMarker);
      const replyText = cleanedLegacy.matched ? cleanedLegacy.text : textAfterFinalMarker;
      const calledAskDecision =
        isBackgroundAutoWakeTurn &&
        (traceSteps.some(
          (s) => s.kind === "tool" && /anna_ask_decision/i.test(s.toolName ?? s.title ?? ""),
        ) ||
          this.deps.repos.decisions
            .listPending()
            .some((d) => d.createdAt >= turnStartedAt));
      const releaseFailed =
        isBackgroundAutoWakeTurn &&
        traceSteps.some(
          (s) =>
            s.kind === "tool" &&
            /anna_manage_release/i.test(s.toolName ?? s.title ?? "") &&
            (s.status === "error" || (typeof s.result === "string" && /"ok"\s*:\s*false|"status"\s*:\s*"failed"/i.test(s.result))),
        );
      const hasRunningProjectWorkers =
        isBackgroundAutoWakeTurn &&
        autoWakeProjectIds.length > 0 &&
        autoWakeProjectIds.some((pid) => {
          const workers = this.deps.repos.subAgents.list({ projectId: pid, includeArchived: false });
          return workers.some(
            (w) =>
              !w.merged &&
              w.archivedAt == null &&
              !w.takeoverActive &&
              !w.bypassOrchestrator &&
              (w.status === "running" || w.status === "provisioning"),
          );
        });
      const interruptedAutoWakeWithProgress =
        isBackgroundAutoWakeTurn &&
        (steered || userStopped) &&
        (rawResultText.length > 0 || hasAnyTool);
      const expandDecision = isBackgroundAutoWakeTurn
        ? evaluateAutoWakeExpandPolicy({
            explicitFinalDelivery: finalDeliveryMatch.matched,
            hasAnomaly: autoWakeHasAnomaly,
            calledAskDecision,
            releaseFailed,
            replyText,
            traceSteps,
            hasRunningProjectWorkers,
            interruptedWithProgress: interruptedAutoWakeWithProgress,
          })
        : null;
      const isFinalDelivery = Boolean(expandDecision?.isFinalDelivery);
      const shouldEscalateAutoWakeReply = Boolean(expandDecision?.shouldExpand);
      const autoWakeSummary =
        isBackgroundAutoWakeTurn && !shouldEscalateAutoWakeReply
          ? buildAutoWakeCollapsedSummary(replyText, traceSteps, autoWakeCardCodes)
          : undefined;
      const thinkLabel = formatThinkingLabel(reportedThinking ?? undefined);
      const conciseSubtag = [reportedModelId ?? "", thinkLabel].filter(Boolean).join(" · ");
      const enrichedMeta: Record<string, unknown> = {
        ...(reply.meta ?? {}),
        traceTurnId: input.turnId,
        cli,
        ...(reportedModelId ? { modelId: reportedModelId } : {}),
        ...(reportedThinking ? { thinking: reportedThinking } : {}),
        ...(isBackgroundAutoWakeTurn
          ? shouldEscalateAutoWakeReply
            ? {
                routedFrom: "subagent_autowake",
                visibility: "visible",
                backgroundAutoWake: false,
                autoWakeEscalated: true,
                ...(autoWakeHasAnomaly ? { autoWakeHasAnomaly: true } : {}),
                ...(calledAskDecision ? { autoWakeHasDecision: true } : {}),
                ...(releaseFailed ? { autoWakeReleaseFailed: true } : {}),
                ...(isFinalDelivery ? { autoWakeFinalDelivery: true } : {}),
                ...(expandDecision && expandDecision.reasons.length > 0
                  ? { autoWakeExpandReasons: expandDecision.reasons }
                  : {}),
                ...(autoWakeCardCodes.length > 0 ? { autoWakeCardCodes } : {}),
              }
            : {
                routedFrom: "subagent_autowake",
                visibility: "collapsed",
                backgroundAutoWake: false,
                silent: false,
                ...(autoWakeSummary ? { autoWakeSummary } : {}),
                ...(autoWakeCardCodes.length > 0 ? { autoWakeCardCodes } : {}),
              }
          : {}),
      };
      this.deps.sqlite.transaction(() => {
        const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
        const msg = this.deps.repos.messages.create({
          seqId: placeholderSeq,
          channel: "anna",
          senderKind: "anna",
          senderName,
          subtag: conciseSubtag,
          contentMd: replyText,
          meta: enrichedMeta,
        });
        const ev = this.deps.journal.append({
          type: "chat.message",
          payload: { message: msg },
        });
        this.deps.sqlite.db
          .query("UPDATE messages SET seq_id = ? WHERE id = ?")
          .run(ev.seqId, msg.id);
        if (markRecoveryCompletedInTx) {
          this.deps.repos.recovery.markCompleted("anna:global", input.turnId);
        }
      });

      return replyText;
    } catch (err) {
      if (wasDaemonShutdown(abortCtrl.signal)) {
        return "";
      }
      if (!abortCtrl.signal.aborted && this.deps.networkRecovery) {
        const netErr = detectNetworkDisconnectFromError(err);
        if (netErr) {
          this.deps.coalescer.flushNow();
          this.deps.networkRecovery.recordInterruption({
            conversationKey: "anna:global",
            channel: "anna",
            projectId: null,
            subAgentId: null,
            externalSid: sidExternalForCatch,
            worktreePath: null,
            originalPrompt: input.prompt,
            errorReason: netErr,
          });
          return "";
        }
      }
      if (!isFreshSession) {
        if (wasUserStopped(abortCtrl.signal)) {
          this.deps.repos.recovery.markCancelled("anna:global", { turnId: input.turnId });
        } else {
          const errMsg = err instanceof Error ? err.message : String(err);
          const existingStructured = (err as { annaLastError?: WorkerLastErrorDTO } | null)?.annaLastError;
          const diag = existingStructured ? null : classifyWorkerErrorText(errMsg);
          const lastError: WorkerLastErrorDTO = existingStructured ?? {
            category: diag?.category ?? "process_error",
            ...(diag?.code ? { code: diag.code } : {}),
            message: diag?.message ?? errMsg.slice(0, 260),
            ...(diag?.recoveryHint ? { recoveryHint: diag.recoveryHint } : {}),
            at: Date.now(),
            recoverable: diag?.recoverable ?? true,
          };
          this.deps.repos.settings.setAnnaLastError(lastError, input.prompt);
          this.deps.repos.recovery.markFailed("anna:global", lastError.message, input.turnId);
          if (err && typeof err === "object") {
            const enriched = err as {
              annaLastError?: WorkerLastErrorDTO;
              failedPrompt?: string;
              cli?: string;
            };
            if (!enriched.annaLastError) enriched.annaLastError = lastError;
            if (!enriched.failedPrompt) enriched.failedPrompt = input.prompt;
            if (!enriched.cli) enriched.cli = cli;
          }
        }
      }
      throw err;
    } finally {
      this.deps.coalescer.clearTurnStreams(input.turnId);
      trace?.end(abortCtrl.signal.aborted ? "aborted" : "error", {
        stopReason: abortCtrl.signal.aborted ? "cancelled" : "error",
        exitCode: abortCtrl.signal.aborted ? 0 : 1,
      }); // no-op unless the turn threw
      this.deps.clearAbortController(abortKey, abortCtrl);
      if (mcpSessionToken) {
        this.deps.mcpGateway.revokeSessionToken(mcpSessionToken);
      }
      if (this.deps.repos.settings.get().annaStatus === "running") {
        this.deps.repos.settings.setAnnaStatus("idle");
      }
    }
  }
}
