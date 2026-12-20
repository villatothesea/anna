import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  AnnaRpcError,
  JSON_RPC_ERRORS,
  PLUGIN_AGENT_LIMITS,
  PLUGIN_AGENT_ORCHESTRATOR_ID,
  buildPluginAgentTurnPrompt,
  sanitizePluginAgentRefs,
  type CliDriverId,
  type PluginAgentInfo,
  type PluginAgentMessage,
  type PluginAgentRef,
  type PluginAgentSessionInfo,
  type SubAgentDTO,
  type ThinkingLevel,
} from "@anna/shared";
import type { AnnaPaths } from "../config/paths.ts";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import type { DriverFactory } from "../harness/driver-factory.ts";
import { selectTurnModel, selectSubAgentTurnModel } from "../harness/model-selection.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import { safeJsonParse, uuidv7 } from "../utils/id.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";

/**
 * Right-pane plugin agent channel (`plugin.agent.*`).
 *
 * Every session is an ISOLATED conversation keyed by `(pluginId, agentId, scopeKey)`: its own rows in
 * `plugin_agent_sessions` / `plugin_agent_messages`, its own CLI session id and a read-only sandbox cwd.
 * It borrows the chosen agent's CLI / model / persona only — it never reads or writes the ANNA global
 * conversation (`messages` channel `anna`, `anna:global` sid), a project agent's transcript or its CLI
 * session, and it gets no ANNA MCP gateway (no dispatching, no memory writes). Events are broadcast-only
 * (`plugin.agent.delta|message|turn`) and never routed into any chat channel.
 */
export interface PluginAgentServiceDeps {
  sqlite: AnnaSqlite;
  repos: Repositories;
  journal: EventJournal;
  driverFactory: DriverFactory;
  paths: AnnaPaths;
  processRegistry: ProcessTreeRegistry;
}

interface SessionRow {
  id: string;
  plugin_id: string;
  agent_id: string;
  scope_key: string;
  title: string | null;
  external_sid: string | null;
  sid_cli: string | null;
  created_at: number;
  updated_at: number;
}

interface MessageRow {
  id: string;
  session_id: string;
  role: string;
  text: string;
  refs_json: string | null;
  is_error: number;
  created_at: number;
}

interface ProfileRow {
  id: string;
  plugin_id: string;
  name: string;
  role: string | null;
  instructions: string | null;
  cli_driver: string | null;
  created_at: number;
  updated_at: number;
}

interface ResolvedAgent {
  info: PluginAgentInfo;
  cli: CliDriverId;
  model: { modelId?: string; thinkingLevel?: ThinkingLevel };
  persona: string;
}

const INACTIVE_AGENT_STATUSES = new Set(["discarded", "archived", "pending_gc"]);
const DELTA_FLUSH_MS = 40;

function rowToSession(r: SessionRow): PluginAgentSessionInfo {
  return {
    id: r.id,
    pluginId: r.plugin_id,
    agentId: r.agent_id,
    scopeKey: r.scope_key,
    ...(r.title ? { title: r.title } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToMessage(r: MessageRow): PluginAgentMessage {
  const refs = safeJsonParse<PluginAgentRef[]>(r.refs_json, []);
  const role = r.role === "user" || r.role === "assistant" || r.role === "system" ? r.role : "system";
  return {
    id: r.id,
    role,
    text: r.text,
    at: r.created_at,
    ...(refs.length > 0 ? { refs } : {}),
    ...(r.is_error ? { error: true } : {}),
  };
}

function notFound(what: string): AnnaRpcError {
  return new AnnaRpcError("NOT_FOUND", what, JSON_RPC_ERRORS.NOT_FOUND);
}

export class PluginAgentService {
  private readonly running = new Map<string, { turnId: string; abort: AbortController }>();

  constructor(private readonly deps: PluginAgentServiceDeps) {}

  private get db() {
    return this.deps.sqlite.db;
  }

  /* ------------------------------------------ agents ------------------------------------------ */

  public listAgents(pluginId?: string): { agents: PluginAgentInfo[]; canCreate: boolean } {
    const state = this.deps.repos.settings.get();
    const agents: PluginAgentInfo[] = [
      {
        id: PLUGIN_AGENT_ORCHESTRATOR_ID,
        name: "ANNA 总控",
        kind: "orchestrator",
        role: "全局总控（插件内隔离会话，不进入主对话）",
        cliDriver: state.annaCliDriver,
        ...(state.annaBotSettings.modelId ? { modelId: state.annaBotSettings.modelId } : {}),
        available: true,
      },
    ];
    for (const p of this.listProfiles(pluginId)) agents.push(this.profileToInfo(p));
    const projectNames = new Map<string, string>();
    for (const sa of this.deps.repos.subAgents.list({ includeArchived: false })) {
      if (INACTIVE_AGENT_STATUSES.has(sa.status) || sa.archivedAt != null) continue;
      let projectName = projectNames.get(sa.projectId);
      if (projectName === undefined) {
        projectName = this.deps.repos.projects.getById(sa.projectId)?.name ?? "";
        projectNames.set(sa.projectId, projectName);
      }
      agents.push(this.subAgentToInfo(sa, projectName));
    }
    return { agents, canCreate: true };
  }

  /** Creates (or binds to the existing same-named) plugin assistant profile. */
  public createAgent(input: { pluginId: string; name: string; role?: string; instructions?: string; cliDriver?: CliDriverId }): { agent: PluginAgentInfo; created: boolean } {
    const name = input.name.trim().slice(0, PLUGIN_AGENT_LIMITS.nameChars);
    const existing = this.db
      .query("SELECT * FROM plugin_agent_profiles WHERE plugin_id = ? AND name = ?")
      .get(input.pluginId, name) as ProfileRow | null;
    const now = Date.now();
    if (existing) {
      const role = input.role?.trim() || existing.role;
      const instructions = input.instructions?.trim() || existing.instructions;
      this.db
        .query("UPDATE plugin_agent_profiles SET role = ?, instructions = ?, cli_driver = COALESCE(?, cli_driver), updated_at = ? WHERE id = ?")
        .run(role ?? null, instructions ?? null, input.cliDriver ?? null, now, existing.id);
      const row = this.db.query("SELECT * FROM plugin_agent_profiles WHERE id = ?").get(existing.id) as ProfileRow;
      return { agent: this.profileToInfo(row), created: false };
    }
    const id = uuidv7("pa");
    this.db
      .query(
        `INSERT INTO plugin_agent_profiles (id, plugin_id, name, role, instructions, cli_driver, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.pluginId,
        name,
        input.role?.trim() || null,
        input.instructions?.slice(0, PLUGIN_AGENT_LIMITS.instructionsChars) || null,
        input.cliDriver ?? null,
        now,
        now,
      );
    const row = this.db.query("SELECT * FROM plugin_agent_profiles WHERE id = ?").get(id) as ProfileRow;
    return { agent: this.profileToInfo(row), created: true };
  }

  /* ----------------------------------------- sessions ----------------------------------------- */

  public openSession(input: { pluginId: string; agentId: string; scopeKey: string; title?: string }): {
    session: PluginAgentSessionInfo;
    messages: PluginAgentMessage[];
  } {
    this.resolveAgent(input.agentId, input.pluginId); // validates the agent exists
    const scopeKey = input.scopeKey.trim().slice(0, PLUGIN_AGENT_LIMITS.scopeKeyChars);
    let row = this.db
      .query("SELECT * FROM plugin_agent_sessions WHERE plugin_id = ? AND agent_id = ? AND scope_key = ?")
      .get(input.pluginId, input.agentId, scopeKey) as SessionRow | null;
    const now = Date.now();
    if (!row) {
      const id = uuidv7("pas");
      this.db
        .query(
          `INSERT INTO plugin_agent_sessions (id, plugin_id, agent_id, scope_key, title, external_sid, sid_cli, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
        )
        .run(id, input.pluginId, input.agentId, scopeKey, input.title?.trim() || null, now, now);
      row = this.db.query("SELECT * FROM plugin_agent_sessions WHERE id = ?").get(id) as SessionRow;
    } else if (input.title?.trim() && input.title.trim() !== row.title) {
      this.db.query("UPDATE plugin_agent_sessions SET title = ?, updated_at = ? WHERE id = ?").run(input.title.trim(), now, row.id);
      row = { ...row, title: input.title.trim(), updated_at: now };
    }
    return { session: rowToSession(row), messages: this.listMessages(row.id, PLUGIN_AGENT_LIMITS.historyMessages) };
  }

  public history(sessionId: string, limit?: number): { session: PluginAgentSessionInfo; messages: PluginAgentMessage[]; running: boolean } {
    const row = this.requireSession(sessionId);
    return {
      session: rowToSession(row),
      messages: this.listMessages(sessionId, limit ?? PLUGIN_AGENT_LIMITS.historyMessages),
      running: this.running.has(sessionId),
    };
  }

  public abort(sessionId: string): { aborted: boolean } {
    const run = this.running.get(sessionId);
    if (!run) return { aborted: false };
    run.abort.abort();
    return { aborted: true };
  }

  /**
   * Stores the user message and starts the turn in the background; the reply streams as
   * `plugin.agent.delta` and lands as `plugin.agent.message` (+ `plugin.agent.turn`).
   */
  public send(input: { sessionId: string; text: string; context?: string; refs?: unknown[] }): { message: PluginAgentMessage; turnId: string } {
    const session = this.requireSession(input.sessionId);
    if (this.running.has(session.id)) {
      throw new AnnaRpcError("CONFLICT", "A reply is still running in this plugin session.", JSON_RPC_ERRORS.CONFLICT);
    }
    const agent = this.resolveAgent(session.agent_id, session.plugin_id);
    if (!agent.info.available) {
      throw new AnnaRpcError("CLI_UNAVAILABLE", `Agent '${agent.info.name}' is not available.`, JSON_RPC_ERRORS.CLI_UNAVAILABLE);
    }
    const refs = sanitizePluginAgentRefs(input.refs);
    const text = input.text.trim().slice(0, PLUGIN_AGENT_LIMITS.textChars);
    const message = this.insertMessage(session.id, "user", text, refs, false);
    const turnId = uuidv7("pturn");
    const abort = new AbortController();
    this.running.set(session.id, { turnId, abort });
    const prompt = buildPluginAgentTurnPrompt({ text, context: input.context, refs });
    void this.runTurn(session, agent, prompt, turnId, abort).finally(() => {
      if (this.running.get(session.id)?.turnId === turnId) this.running.delete(session.id);
    });
    return { message, turnId };
  }

  /** Aborts every running plugin turn (daemon shutdown). */
  public abortAll(): void {
    for (const run of this.running.values()) run.abort.abort();
  }

  /* ----------------------------------------- internals ---------------------------------------- */

  private async runTurn(session: SessionRow, agent: ResolvedAgent, prompt: string, turnId: string, abort: AbortController): Promise<void> {
    const base = { sessionId: session.id, pluginId: session.plugin_id, turnId };
    const messageId = uuidv7("pam");
    this.deps.journal.emitTransient({ type: "plugin.agent.turn", payload: { ...base, state: "running" } });

    let pending = "";
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!pending) return;
      const textDelta = pending;
      pending = "";
      this.deps.journal.emitTransient({ type: "plugin.agent.delta", payload: { ...base, messageId, textDelta } });
    };

    try {
      const { driver, executablePath } = await this.deps.driverFactory.resolveDriver(agent.cli);
      const cwd = join(this.deps.paths.annaHome, "sandbox", "plugins", session.plugin_id.replace(/[^a-z0-9.-]/g, "_"));
      mkdirSync(cwd, { recursive: true });
      const externalSid = session.external_sid && session.sid_cli === agent.cli ? session.external_sid : null;
      const recent = this.listMessages(session.id, 13).slice(0, -1); // without the just-stored user message
      const newSessionPreamble =
        recent.length > 0
          ? `<recent_conversation_handoff>\n${recent
              .map((m) => `${m.role === "user" ? "用户" : m.role === "assistant" ? "助手" : "系统"}: ${m.text.slice(0, 1200)}`)
              .join("\n")}\n</recent_conversation_handoff>`
          : undefined;
      const scopeKey = `plugin:${session.id}`;
      const result = await driver.runTurn({
        cli: agent.cli,
        executablePath,
        cwd,
        prompt,
        systemPrompt: agent.persona,
        permissionMode: "readOnly",
        ...agent.model,
        externalSid,
        ...(newSessionPreamble ? { newSessionPreamble } : {}),
        sessionScopeKey: scopeKey,
        env: {
          ...WINDOWS_BASE_AGENT_ENV,
          ANNA_HOME: this.deps.paths.annaHome,
          ANNA_ROLE: "plugin",
          ANNA_PLUGIN_ID: session.plugin_id,
        },
        rawLogPath: join(this.deps.paths.logsDir, `plugin-agent-${session.id}.jsonl`),
        processGuardKey: scopeKey,
        paths: this.deps.paths,
        processRegistry: this.deps.processRegistry,
        signal: abort.signal,
        onEvent: (ev) => {
          if (ev.type === "session_id") {
            this.storeSid(session.id, ev.sessionId, agent.cli);
          } else if (ev.type === "delta" && ev.text) {
            pending += ev.text;
            if (!timer) timer = setTimeout(flush, DELTA_FLUSH_MS);
          }
        },
      });
      flush();
      if (result.externalSid) this.storeSid(session.id, result.externalSid, agent.cli);
      if (result.aborted || abort.signal.aborted) {
        const partial = result.text?.trim();
        if (partial) this.finish(base, this.insertMessage(session.id, "assistant", partial, [], false, messageId));
        this.deps.journal.emitTransient({ type: "plugin.agent.turn", payload: { ...base, state: "aborted" } });
        return;
      }
      const text = result.text?.trim() ?? "";
      if (result.exitCode !== 0 && !text) {
        const msg = this.insertMessage(session.id, "assistant", `回复失败（${agent.cli} 退出码 ${result.exitCode}）`, [], true, messageId);
        this.finish(base, msg);
        this.deps.journal.emitTransient({ type: "plugin.agent.turn", payload: { ...base, state: "error", error: msg.text } });
        return;
      }
      this.finish(base, this.insertMessage(session.id, "assistant", text || "（空回复）", [], false, messageId));
      this.deps.journal.emitTransient({ type: "plugin.agent.turn", payload: { ...base, state: "done" } });
    } catch (err) {
      flush();
      const reason = err instanceof Error ? err.message : String(err);
      const msg = this.insertMessage(session.id, "assistant", `回复失败：${reason.slice(0, 400)}`, [], true, messageId);
      this.finish(base, msg);
      this.deps.journal.emitTransient({ type: "plugin.agent.turn", payload: { ...base, state: "error", error: reason.slice(0, 400) } });
    }
  }

  private finish(base: { sessionId: string; pluginId: string; turnId: string }, message: PluginAgentMessage): void {
    this.deps.journal.emitTransient({ type: "plugin.agent.message", payload: { ...base, message } });
  }

  private storeSid(sessionId: string, sid: string, cli: CliDriverId): void {
    this.db
      .query("UPDATE plugin_agent_sessions SET external_sid = ?, sid_cli = ?, updated_at = ? WHERE id = ?")
      .run(sid, cli, Date.now(), sessionId);
  }

  private insertMessage(
    sessionId: string,
    role: PluginAgentMessage["role"],
    text: string,
    refs: PluginAgentRef[],
    isError: boolean,
    id: string = uuidv7("pam"),
  ): PluginAgentMessage {
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO plugin_agent_messages (id, session_id, role, text, refs_json, is_error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, sessionId, role, text, refs.length > 0 ? JSON.stringify(refs) : null, isError ? 1 : 0, now);
    this.db.query("UPDATE plugin_agent_sessions SET updated_at = ? WHERE id = ?").run(now, sessionId);
    return rowToMessage({ id, session_id: sessionId, role, text, refs_json: refs.length > 0 ? JSON.stringify(refs) : null, is_error: isError ? 1 : 0, created_at: now });
  }

  private listMessages(sessionId: string, limit: number): PluginAgentMessage[] {
    const rows = this.db
      .query("SELECT * FROM plugin_agent_messages WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(sessionId, Math.max(1, Math.min(PLUGIN_AGENT_LIMITS.historyMessages, limit))) as MessageRow[];
    return rows.reverse().map(rowToMessage);
  }

  private requireSession(sessionId: string): SessionRow {
    const row = this.db.query("SELECT * FROM plugin_agent_sessions WHERE id = ?").get(sessionId) as SessionRow | null;
    if (!row) throw notFound(`Plugin agent session not found: ${sessionId}`);
    return row;
  }

  private listProfiles(pluginId?: string): ProfileRow[] {
    return (
      pluginId
        ? this.db.query("SELECT * FROM plugin_agent_profiles WHERE plugin_id = ? ORDER BY created_at").all(pluginId)
        : this.db.query("SELECT * FROM plugin_agent_profiles ORDER BY created_at").all()
    ) as ProfileRow[];
  }

  private profileToInfo(p: ProfileRow): PluginAgentInfo {
    const state = this.deps.repos.settings.get();
    return {
      id: p.id,
      name: p.name,
      kind: "assistant",
      ...(p.role ? { role: p.role } : {}),
      ...(p.instructions ? { description: p.instructions.slice(0, 160) } : {}),
      cliDriver: (p.cli_driver as CliDriverId | null) ?? state.annaCliDriver,
      available: true,
      createdByPlugin: p.plugin_id,
    };
  }

  private subAgentToInfo(sa: SubAgentDTO, projectName: string): PluginAgentInfo {
    return {
      id: sa.id,
      name: sa.code || sa.handle || sa.id,
      kind: sa.agentRole === "companion" ? "companion" : "worker",
      ...(sa.taskTitle ? { role: sa.taskTitle } : {}),
      ...(sa.taskSummary ? { description: sa.taskSummary } : {}),
      projectId: sa.projectId,
      ...(projectName ? { projectName } : {}),
      cliDriver: sa.cliDriver,
      ...(sa.modelId ? { modelId: sa.modelId } : {}),
      available: true,
    };
  }

  private resolveAgent(agentId: string, pluginId: string): ResolvedAgent {
    const isolation =
      "这是一个右栏插件内的隔离会话：它与 ANNA 主对话、项目 Worker 的任务会话完全隔离，你看不到也不会写入它们。" +
      "不要派单、不要修改任何文件、不要调用 ANNA 工具；只根据用户消息与 <plugin_context> / <attached_refs> 中插件提供的上下文作答，" +
      "并严格遵守插件上下文要求的输出格式。用简体中文简洁回答。";
    const state = this.deps.repos.settings.get();
    if (agentId === PLUGIN_AGENT_ORCHESTRATOR_ID) {
      const info = this.listAgents(pluginId).agents[0]!;
      return {
        info,
        cli: state.annaCliDriver,
        model: selectTurnModel(state.annaCliDriver, {
          cli: state.annaBotSettings.cli,
          modelId: state.annaBotSettings.modelId,
          thinking: state.annaBotSettings.thinking,
        }),
        persona: `你是 ANNA（用户的全局总控助手），此刻在插件「${pluginId}」中为用户提供协助。\n${isolation}`,
      };
    }
    const profile = this.db.query("SELECT * FROM plugin_agent_profiles WHERE id = ?").get(agentId) as ProfileRow | null;
    if (profile) {
      const cli = ((profile.cli_driver as CliDriverId | null) ?? state.annaCliDriver) as CliDriverId;
      const role = profile.role ? `（${profile.role}）` : "";
      const instructions = profile.instructions ? `\n\n${profile.instructions}` : "";
      return {
        info: this.profileToInfo(profile),
        cli,
        model: cli === state.annaCliDriver
          ? selectTurnModel(cli, { cli: state.annaBotSettings.cli, modelId: state.annaBotSettings.modelId, thinking: state.annaBotSettings.thinking })
          : {},
        persona: `你是「${profile.name}」${role}。${instructions}\n\n${isolation}`,
      };
    }
    const sa = this.deps.repos.subAgents.getById(agentId);
    if (!sa || INACTIVE_AGENT_STATUSES.has(sa.status)) throw notFound(`Agent not found: ${agentId}`);
    const project = this.deps.repos.projects.getById(sa.projectId);
    return {
      info: this.subAgentToInfo(sa, project?.name ?? ""),
      cli: sa.cliDriver,
      model: selectSubAgentTurnModel(sa, project?.modelConfig ?? null),
      persona:
        `你是项目「${project?.name ?? sa.projectId}」中的 Agent「${sa.code}」` +
        (sa.taskTitle ? `（职责：${sa.taskTitle}）` : "") +
        `，此刻在插件「${pluginId}」中以你的角色视角协助用户。\n${isolation}`,
    };
  }
}
