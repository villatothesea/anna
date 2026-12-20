import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  AnnaRpcError,
  JSON_RPC_ERRORS,
  SIDE_THREAD_LIMITS,
  buildSideThreadTurnPrompt,
  clampSideText,
  deriveSideThreadAutoTitle,
  formatSideParentContextBlock,
  type CliDriverId,
  type SideMessageDTO,
  type SideParentContextItem,
  type SideThreadDTO,
  type SideThreadStatus,
  type ThinkingLevel,
} from "@anna/shared";
import type { AnnaPaths } from "../config/paths.ts";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { DriverFactory } from "../harness/driver-factory.ts";
import { selectSubAgentTurnModel, selectTurnModel } from "../harness/model-selection.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import { uuidv7 } from "../utils/id.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";

/**
 * Ephemeral `/side` floating drawer pure-chat engine (`sideThread.*`).
 *
 * Key architectural guarantees:
 * - **Purely in-memory & burn-after-reading**: zero SQLite persistence, never touches `messages`,
 *   `chat_queue`, `global_memory`, `project_memory`, `system_state`, or `agent_turns`.
 * - **Zero main-queue blocking**: completely decoupled from `CommandBus` serial locks and
 *   `anna:global` / Worker queues; multiple `/side` threads (`#1`, `#2`, ...) stream in parallel
 *   even while ANNA or Workers are busy executing long-running orchestration tasks.
 * - **Pure Q&A sandbox**: runs with `permissionMode: "readOnly"`, dedicated empty sandbox `cwd`,
 *   and zero MCP tools mounted (`mcpUrl: undefined`, no `extraMcpServers`).
 * - **Clean cancellation & teardown**: cancels via `AbortController` + driver `registerForceCancel`
 *   + `ProcessTreeRegistry.kill` + `DriverFactory.evictWarmSession` so no orphan child processes
 *   or warm sessions survive cancel/close/shutdown.
 */
export interface SideThreadServiceDeps {
  repos: Repositories;
  journal: EventJournal;
  driverFactory: DriverFactory;
  paths: AnnaPaths;
  processRegistry: ProcessTreeRegistry;
}

interface RunningSideTurn {
  turnId: string;
  messageId: string;
  abort: AbortController;
  forceCancel?: () => void;
  accumulatedText: string;
  settled: boolean;
  flushDelta: () => void;
  clearDeltaTimer: () => void;
}

interface SideThreadRecord {
  id: string;
  parentConversationKey: string;
  slotIndex: number;
  title: string;
  customTitle: boolean;
  status: SideThreadStatus;
  activeTurnId: string | null;
  lastError: string | null;
  cliDriver: CliDriverId;
  modelId: string | null;
  thinkingLevel?: ThinkingLevel;
  externalSid: string | null;
  sidCli: CliDriverId | null;
  messages: SideMessageDTO[];
  createdAt: number;
  updatedAt: number;
  closed: boolean;
  activeTurn: RunningSideTurn | null;
  rawLogPath: string;
}

const DELTA_FLUSH_MS = 40;
const SIDE_THREAD_SYSTEM_PROMPT = [
  "你是 ANNA 主界面悬浮 `/side` 旁白抽屉中的轻量纯聊天助手。",
  "定位与红线：",
  "1. 这是一个阅后即焚的独立旁白纯问答会话，与主会话队列及数据库完全隔离，关闭即销毁。",
  "2. 严禁修改任何项目文件、执行破坏性命令、派发 Worker、或写入记忆/数据库（本会话不挂载编排工具，且为只读沙箱）。",
  "3. 若用户消息附带 `<parent_conversation_context readonly=\"true\">` 或 `<quoted_text>`，仅将其作为只读背景参考回答问题，不要试图继续或接管主会话任务。",
  "4. 默认使用与用户相同的语言（中文优先）给出清晰、简洁、规范 Markdown 排版的回复。",
].join("\n");

function scopeKeyFor(threadId: string): string {
  return `side_thread:${threadId}`;
}

function notFound(threadId: string): AnnaRpcError {
  return new AnnaRpcError("NOT_FOUND", `Side thread not found: ${threadId}`, JSON_RPC_ERRORS.NOT_FOUND);
}

function toDto(record: SideThreadRecord): SideThreadDTO {
  return {
    id: record.id,
    parentConversationKey: record.parentConversationKey,
    slotIndex: record.slotIndex,
    title: record.title,
    status: record.status,
    activeTurnId: record.activeTurnId,
    lastError: record.lastError,
    cliDriver: record.cliDriver,
    modelId: record.modelId,
    messages: record.messages.map((m) => ({ ...m })),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export class SideThreadService {
  private readonly threads = new Map<string, SideThreadRecord>();

  constructor(private readonly deps: SideThreadServiceDeps) {}

  /** Lists currently open ephemeral side threads, optionally filtered by `parentConversationKey`. */
  public list(parentConversationKey?: string): { threads: SideThreadDTO[] } {
    const filterKey = parentConversationKey?.trim() || null;
    const matched: SideThreadRecord[] = [];
    for (const record of this.threads.values()) {
      if (record.closed) continue;
      if (filterKey && record.parentConversationKey !== filterKey) continue;
      matched.push(record);
    }
    matched.sort((a, b) => {
      if (!filterKey && a.parentConversationKey !== b.parentConversationKey) {
        return a.parentConversationKey.localeCompare(b.parentConversationKey);
      }
      if (a.slotIndex !== b.slotIndex) return a.slotIndex - b.slotIndex;
      return a.createdAt - b.createdAt;
    });
    return { threads: matched.map(toDto) };
  }

  /** Creates a new in-memory ephemeral `/side` thread attached to `parentConversationKey`. */
  public create(input: {
    parentConversationKey: string;
    title?: string;
    cliDriver?: CliDriverId;
    modelId?: string;
  }): { thread: SideThreadDTO } {
    const parentConversationKey = input.parentConversationKey.trim();
    if (!parentConversationKey) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "parentConversationKey is required",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    if (this.threads.size >= SIDE_THREAD_LIMITS.maxTotalThreads) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Maximum open side threads (${SIDE_THREAD_LIMITS.maxTotalThreads}) reached; close an existing side thread first.`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const usedSlots = new Set<number>();
    let parentCount = 0;
    for (const existing of this.threads.values()) {
      if (existing.closed) continue;
      if (existing.parentConversationKey === parentConversationKey) {
        parentCount += 1;
        usedSlots.add(existing.slotIndex);
      }
    }
    if (parentCount >= SIDE_THREAD_LIMITS.maxThreadsPerParent) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Maximum side threads (${SIDE_THREAD_LIMITS.maxThreadsPerParent}) reached for this conversation; close one first.`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    let slotIndex = 1;
    while (usedSlots.has(slotIndex)) {
      slotIndex += 1;
    }

    const resolvedModel = this.resolveCliAndModel(parentConversationKey, input.cliDriver, input.modelId);
    const customTitle = clampSideText(input.title, SIDE_THREAD_LIMITS.maxTitleChars);
    const now = Date.now();
    const id = uuidv7("side");

    const record: SideThreadRecord = {
      id,
      parentConversationKey,
      slotIndex,
      title: customTitle || `旁白 #${slotIndex}`,
      customTitle: customTitle.length > 0,
      status: "idle",
      activeTurnId: null,
      lastError: null,
      cliDriver: resolvedModel.cliDriver,
      modelId: resolvedModel.modelId ?? null,
      ...(resolvedModel.thinkingLevel ? { thinkingLevel: resolvedModel.thinkingLevel } : {}),
      externalSid: null,
      sidCli: null,
      messages: [],
      createdAt: now,
      updatedAt: now,
      closed: false,
      activeTurn: null,
      rawLogPath: join(this.deps.paths.logsDir, `side-thread-${id}.jsonl`),
    };

    this.threads.set(id, record);
    const dto = toDto(record);
    this.emitUpdated(dto);
    return { thread: dto };
  }

  /**
   * Sends a pure-chat prompt to an ephemeral side thread. Returns immediately while the reply
   * streams in the background via transient `sideThread.delta` / `sideThread.updated` events.
   */
  public send(input: {
    threadId: string;
    text: string;
    quoteText?: string;
    includeParentContext?: boolean;
    parentContextLimit?: number;
  }): { thread: SideThreadDTO; message: SideMessageDTO; turnId: string } {
    const record = this.requireThread(input.threadId);
    if (record.activeTurn || record.status === "streaming") {
      throw new AnnaRpcError(
        "CONFLICT",
        "A reply is still streaming in this side thread.",
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const text = clampSideText(input.text, SIDE_THREAD_LIMITS.maxPromptChars);
    if (!text) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Message text cannot be empty.",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const quoteText = clampSideText(input.quoteText, SIDE_THREAD_LIMITS.maxQuoteChars);
    const includeParentContext = Boolean(input.includeParentContext);
    const parentContextItems = includeParentContext
      ? this.readParentContext(record.parentConversationKey, input.parentContextLimit)
      : [];
    const parentContextBlock = formatSideParentContextBlock(parentContextItems);

    const now = Date.now();
    const userMsg: SideMessageDTO = {
      id: uuidv7("smsg"),
      role: "user",
      text,
      ...(quoteText ? { quoteText } : {}),
      ...(includeParentContext ? { includedParentContext: true } : {}),
      createdAt: now,
    };

    this.appendMessage(record, userMsg);
    if (!record.customTitle && record.messages.filter((m) => m.role === "user").length === 1) {
      record.title = deriveSideThreadAutoTitle(text, record.title);
    }

    const turnId = uuidv7("sturn");
    const assistantMessageId = uuidv7("smsg");
    const abort = new AbortController();

    let pendingDelta = "";
    let deltaTimer: ReturnType<typeof setTimeout> | null = null;
    const clearDeltaTimer = () => {
      if (deltaTimer) {
        clearTimeout(deltaTimer);
        deltaTimer = null;
      }
    };
    const flushDelta = () => {
      clearDeltaTimer();
      if (!pendingDelta || record.closed) {
        pendingDelta = "";
        return;
      }
      const textDelta = pendingDelta;
      pendingDelta = "";
      this.deps.journal.emitTransient({
        type: "sideThread.delta",
        payload: {
          threadId: record.id,
          parentConversationKey: record.parentConversationKey,
          turnId,
          messageId: assistantMessageId,
          textDelta,
        },
      });
    };

    const run: RunningSideTurn = {
      turnId,
      messageId: assistantMessageId,
      abort,
      accumulatedText: "",
      settled: false,
      flushDelta,
      clearDeltaTimer,
    };

    record.activeTurn = run;
    record.status = "streaming";
    record.activeTurnId = turnId;
    record.lastError = null;
    record.updatedAt = now;

    const prompt = buildSideThreadTurnPrompt({
      text,
      quoteText: quoteText || undefined,
      parentContextBlock: parentContextBlock || undefined,
    });

    const dto = toDto(record);
    this.emitUpdated(dto);

    void this.runTurn(record, run, prompt, (chunk) => {
      if (record.closed || run.settled || !chunk) return;
      run.accumulatedText += chunk;
      pendingDelta += chunk;
      if (!deltaTimer) {
        deltaTimer = setTimeout(flushDelta, DELTA_FLUSH_MS);
      }
    });

    return {
      thread: dto,
      message: { ...userMsg },
      turnId,
    };
  }

  /** Gracefully cancels an in-flight side thread turn and reaps any spawned child process tree. */
  public async cancel(threadId: string): Promise<{ cancelled: boolean; thread: SideThreadDTO }> {
    const record = this.requireThread(threadId);
    const run = record.activeTurn;
    if (!run) {
      return { cancelled: false, thread: toDto(record) };
    }

    run.flushDelta();
    run.clearDeltaTimer();
    run.settled = true;
    record.activeTurn = null;
    record.status = "idle";
    record.activeTurnId = null;
    record.lastError = null;
    record.updatedAt = Date.now();

    const partial = run.accumulatedText.trim();
    if (partial) {
      this.appendMessage(record, {
        id: run.messageId,
        role: "assistant",
        text: partial,
        aborted: true,
        createdAt: record.updatedAt,
      });
    }

    const dto = toDto(record);
    this.emitUpdated(dto);

    try {
      run.abort.abort("user");
    } catch {
      // ignore double-abort
    }
    try {
      run.forceCancel?.();
    } catch {
      // ignore driver force-cancel errors
    }

    const scopeKey = scopeKeyFor(record.id);
    await Promise.all([
      this.deps.processRegistry.kill(scopeKey).catch(() => {}),
      this.deps.driverFactory.evictWarmSession(scopeKey).catch(() => {}),
    ]);

    return { cancelled: true, thread: dto };
  }

  /**
   * Closes and immediately destroys an ephemeral side thread from daemon memory (burn-after-reading),
   * aborting any active turn and reclaiming child processes / warm sessions / ephemeral logs.
   */
  public async close(
    threadId: string,
  ): Promise<{ closed: boolean; threadId: string; parentConversationKey: string | null }> {
    const record = this.threads.get(threadId);
    if (!record) {
      return { closed: false, threadId, parentConversationKey: null };
    }

    const parentConversationKey = record.parentConversationKey;
    const rawLogPath = record.rawLogPath;
    record.closed = true;
    this.threads.delete(threadId);

    const run = record.activeTurn;
    record.activeTurn = null;
    if (run) {
      run.settled = true;
      run.clearDeltaTimer();
      try {
        run.abort.abort("closed");
      } catch {
        // ignore
      }
      try {
        run.forceCancel?.();
      } catch {
        // ignore
      }
    }

    // Wipe in-memory transcript & session binding immediately
    record.messages.length = 0;
    record.externalSid = null;
    record.sidCli = null;
    record.activeTurnId = null;
    record.status = "idle";

    const scopeKey = scopeKeyFor(threadId);
    await Promise.all([
      this.deps.driverFactory.evictWarmSession(scopeKey).catch(() => {}),
      this.deps.processRegistry.kill(scopeKey).catch(() => {}),
    ]);
    try {
      rmSync(rawLogPath, { force: true });
    } catch {
      // ignore best-effort temp log cleanup
    }

    this.deps.journal.emitTransient({
      type: "sideThread.closed",
      payload: {
        threadId,
        parentConversationKey,
        closedAt: Date.now(),
      },
    });

    return {
      closed: true,
      threadId,
      parentConversationKey,
    };
  }

  /** Closes and tears down every open side thread (used during daemon stop / shutdown). */
  public async closeAll(): Promise<void> {
    const ids = Array.from(this.threads.keys());
    if (ids.length === 0) return;
    await Promise.all(ids.map((id) => this.close(id).catch(() => {})));
  }

  /* ------------------------------------------ internals ------------------------------------------ */

  private async runTurn(
    record: SideThreadRecord,
    run: RunningSideTurn,
    prompt: string,
    onDelta: (text: string) => void,
  ): Promise<void> {
    const scopeKey = scopeKeyFor(record.id);
    try {
      const { driver, executablePath } = await this.deps.driverFactory.resolveDriver(record.cliDriver);
      if (record.closed || run.settled) return;

      const cwd = join(this.deps.paths.annaHome, "sandbox", "side-threads");
      mkdirSync(cwd, { recursive: true });

      const externalSid =
        record.externalSid && record.sidCli === record.cliDriver ? record.externalSid : null;
      const priorMessages = record.messages.slice(0, -1).slice(-12);
      const newSessionPreamble =
        priorMessages.length > 0
          ? `<recent_side_thread_history>\n${priorMessages
              .map(
                (m) =>
                  `${m.role === "user" ? "用户" : "助手"}: ${clampSideText(m.text, 1200)}`,
              )
              .join("\n")}\n</recent_side_thread_history>`
          : undefined;

      const result = await driver.runTurn({
        cli: record.cliDriver,
        executablePath,
        cwd,
        prompt,
        systemPrompt: SIDE_THREAD_SYSTEM_PROMPT,
        permissionMode: "readOnly",
        ...(record.modelId ? { modelId: record.modelId } : {}),
        ...(record.thinkingLevel ? { thinkingLevel: record.thinkingLevel } : {}),
        externalSid,
        ...(newSessionPreamble ? { newSessionPreamble } : {}),
        sessionScopeKey: scopeKey,
        env: {
          ...WINDOWS_BASE_AGENT_ENV,
          ANNA_HOME: this.deps.paths.annaHome,
          ANNA_ROLE: "side_thread",
          ANNA_SIDE_THREAD_ID: record.id,
        },
        rawLogPath: record.rawLogPath,
        processGuardKey: scopeKey,
        paths: this.deps.paths,
        processRegistry: this.deps.processRegistry,
        signal: run.abort.signal,
        registerForceCancel: (fn) => {
          run.forceCancel = fn;
          return () => {
            if (run.forceCancel === fn) run.forceCancel = undefined;
          };
        },
        onEvent: (ev) => {
          if (record.closed) return;
          if (ev.type === "session_id" && ev.sessionId) {
            record.externalSid = ev.sessionId;
            record.sidCli = record.cliDriver;
          } else if (ev.type === "delta" && ev.text) {
            onDelta(ev.text);
          }
        },
      });

      if (record.closed || run.settled) {
        run.clearDeltaTimer();
        return;
      }

      run.flushDelta();
      run.settled = true;
      if (result.externalSid) {
        record.externalSid = result.externalSid;
        record.sidCli = record.cliDriver;
      }

      const now = Date.now();
      record.activeTurn = null;
      record.activeTurnId = null;
      record.updatedAt = now;

      if (result.aborted || run.abort.signal.aborted) {
        const partial = (result.text?.trim() || run.accumulatedText.trim());
        if (partial) {
          this.appendMessage(record, {
            id: run.messageId,
            role: "assistant",
            text: partial,
            aborted: true,
            createdAt: now,
          });
        }
        record.status = "idle";
        record.lastError = null;
        this.emitUpdated(toDto(record));
        return;
      }

      const finalText = result.text?.trim() || run.accumulatedText.trim();
      const errDetail = result.streamError?.trim() || null;
      if ((result.exitCode !== 0 && !finalText) || (errDetail && !finalText)) {
        const errorText = errDetail
          ? `回复失败：${errDetail.slice(0, 400)}`
          : `回复失败（${record.cliDriver} 退出码 ${result.exitCode}）`;
        record.status = "error";
        record.lastError = errorText;
        this.appendMessage(record, {
          id: run.messageId,
          role: "assistant",
          text: errorText,
          error: true,
          createdAt: now,
        });
        this.emitUpdated(toDto(record));
        return;
      }

      record.status = "idle";
      record.lastError = null;
      this.appendMessage(record, {
        id: run.messageId,
        role: "assistant",
        text: finalText || "（空回复）",
        createdAt: now,
      });
      this.emitUpdated(toDto(record));
    } catch (err) {
      if (record.closed || run.settled) {
        run.clearDeltaTimer();
        return;
      }
      run.flushDelta();
      run.settled = true;
      const reason = (err instanceof Error ? err.message : String(err)).slice(0, 400);
      const errorText = `回复失败：${reason}`;
      const now = Date.now();
      record.activeTurn = null;
      record.activeTurnId = null;
      record.status = "error";
      record.lastError = errorText;
      record.updatedAt = now;
      this.appendMessage(record, {
        id: run.messageId,
        role: "assistant",
        text: errorText,
        error: true,
        createdAt: now,
      });
      this.emitUpdated(toDto(record));
    } finally {
      run.clearDeltaTimer();
      if (record.activeTurn?.turnId === run.turnId) {
        record.activeTurn = null;
      }
    }
  }

  private resolveCliAndModel(
    parentConversationKey: string,
    explicitCli?: CliDriverId,
    explicitModelId?: string,
  ): { cliDriver: CliDriverId; modelId?: string; thinkingLevel?: ThinkingLevel } {
    const state = this.deps.repos.settings.get();
    const globalModel = selectTurnModel(state.annaCliDriver, {
      cli: state.annaBotSettings.cli,
      modelId: state.annaBotSettings.modelId,
      thinking: state.annaBotSettings.thinking,
    });

    let cliDriver: CliDriverId = state.annaCliDriver;
    let modelSelection = globalModel;

    if (
      parentConversationKey.startsWith("subagent:") ||
      parentConversationKey.startsWith("sub_agent:")
    ) {
      const subId = parentConversationKey.startsWith("subagent:")
        ? parentConversationKey.slice("subagent:".length)
        : parentConversationKey.slice("sub_agent:".length);
      const sa = subId ? this.deps.repos.subAgents.getById(subId) : null;
      if (sa) {
        const project = this.deps.repos.projects.getById(sa.projectId);
        cliDriver = sa.cliDriver;
        modelSelection = selectSubAgentTurnModel(sa, project?.modelConfig ?? null);
      }
    } else if (parentConversationKey.startsWith("project:")) {
      const projectId = parentConversationKey.slice("project:".length);
      const project = projectId ? this.deps.repos.projects.getById(projectId) : null;
      const projectCli = project?.modelConfig?.cli ?? project?.modelConfig?.provider;
      if (projectCli) {
        cliDriver = projectCli;
        modelSelection = selectTurnModel(projectCli, project?.modelConfig ?? null);
      }
    }

    if (explicitCli) {
      cliDriver = explicitCli;
      modelSelection =
        explicitCli === state.annaCliDriver
          ? globalModel
          : {};
    }

    const trimmedModel = explicitModelId?.trim();
    return {
      cliDriver,
      ...(trimmedModel
        ? { modelId: trimmedModel }
        : modelSelection.modelId
          ? { modelId: modelSelection.modelId }
          : {}),
      ...(modelSelection.thinkingLevel ? { thinkingLevel: modelSelection.thinkingLevel } : {}),
    };
  }

  /**
   * Read-only lookup of the latest turns from the parent conversation (`messages` table).
   * Never mutates any database state and returns empty array for unknown/empty keys.
   */
  private readParentContext(
    parentConversationKey: string,
    requestedLimit?: number,
  ): SideParentContextItem[] {
    const limit = Math.max(
      1,
      Math.min(
        SIDE_THREAD_LIMITS.maxParentContextMessages,
        Math.floor(requestedLimit ?? SIDE_THREAD_LIMITS.defaultParentContextMessages),
      ),
    );
    try {
      let history: { messages: Array<{ senderName: string; senderKind: string; contentMd: string }> };
      if (parentConversationKey === "anna:global") {
        history = this.deps.repos.messages.listHistory({ channel: "anna", limit });
      } else if (parentConversationKey.startsWith("project:")) {
        const projectId = parentConversationKey.slice("project:".length).trim();
        if (!projectId) return [];
        history = this.deps.repos.messages.listHistory({ channel: "project", projectId, limit });
      } else if (
        parentConversationKey.startsWith("subagent:") ||
        parentConversationKey.startsWith("sub_agent:")
      ) {
        const subAgentId = (
          parentConversationKey.startsWith("subagent:")
            ? parentConversationKey.slice("subagent:".length)
            : parentConversationKey.slice("sub_agent:".length)
        ).trim();
        if (!subAgentId) return [];
        history = this.deps.repos.messages.listHistory({
          channel: "sub_agent",
          subAgentId,
          limit,
        });
      } else {
        return [];
      }

      return history.messages
        .filter((m) => typeof m.contentMd === "string" && m.contentMd.trim().length > 0)
        .map((m) => ({
          senderName: m.senderName,
          senderKind: m.senderKind,
          contentMd: m.contentMd,
        }));
    } catch {
      return [];
    }
  }

  private appendMessage(record: SideThreadRecord, message: SideMessageDTO): void {
    record.messages.push(message);
    if (record.messages.length > SIDE_THREAD_LIMITS.maxMessagesPerThread) {
      record.messages.splice(0, record.messages.length - SIDE_THREAD_LIMITS.maxMessagesPerThread);
    }
  }

  private requireThread(threadId: string): SideThreadRecord {
    const record = this.threads.get(threadId);
    if (!record || record.closed) {
      throw notFound(threadId);
    }
    return record;
  }

  private emitUpdated(thread: SideThreadDTO): void {
    this.deps.journal.emitTransient({
      type: "sideThread.updated",
      payload: { thread },
    });
  }
}
