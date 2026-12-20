/**
 * Structured execution-trace extraction (thinking summaries + tool calls) from each CLI's native
 * event stream. Pure & stateful per turn: drivers create one extractor per run and forward every
 * returned step as an `AgentTurnEvent { type: "trace" }`. A running tool step is re-emitted with the
 * same `id` once it finishes (`ok` / `error`, result summary, durationMs).
 *
 * Shapes verified against real raw JSONL (`~/.anna/logs/*.jsonl`):
 * - ACP (`agy acp`): `session/update` → `agent_thought_chunk { content.text, messageId }`,
 *   `tool_call { toolCallId, title, name, kind, status, rawInput }`,
 *   `tool_call_update { toolCallId, status: pending|in_progress|completed|failed, rawOutput, content[] }`.
 * - Claude Code stream-json: `assistant.message.content[] { thinking | tool_use{id,name,input} }`,
 *   `user.message.content[] { tool_result{tool_use_id, content, is_error} }`.
 * - Codex `exec --json`: `item.started|item.updated|item.completed { item: { id, type, … } }` for
 *   `reasoning`, `command_execution`, `mcp_tool_call`, `file_change`, `web_search`, `todo_list`, `error`.
 */
import type { AgentTraceStep } from "./driver.interface.ts";

export const TRACE_TITLE_MAX = 200;
export const TRACE_TEXT_MAX = 4000;
export const TRACE_ARGS_MAX = 2000;

const TERMINAL_TOOL_STATUSES = new Set(["completed", "failed", "cancelled", "error", "ok"]);
const ERROR_TOOL_STATUSES = new Set(["failed", "cancelled", "error"]);

/**
 * Unified ACP/CLI terminal tool-call status predicate.
 * Shared by `AcpTraceExtractor` and `AcpStdioDriver` so `cancelled` / `error` / `ok`
 * never leak as stale `running` tools in `activeToolCallsByConv` or `inProgressToolCalls`.
 */
export function isTerminalToolStatus(status: string): boolean {
  return TERMINAL_TOOL_STATUSES.has(status.trim().toLowerCase());
}

export function isErrorToolStatus(status: string): boolean {
  return ERROR_TOOL_STATUSES.has(status.trim().toLowerCase());
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

function oneLine(text: string, max = 160): string {
  return clip(text.replace(/\s+/g, " ").trim(), max);
}

/** JSON / text summary of tool arguments (already clipped to {@link TRACE_ARGS_MAX}). */
export function summarizeArgs(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v ? clip(v, TRACE_ARGS_MAX) : undefined;
  try {
    const json = JSON.stringify(v);
    if (!json || json === "{}" || json === "[]") return undefined;
    return clip(json, TRACE_ARGS_MAX);
  } catch {
    return undefined;
  }
}

/** Flattens MCP / Anthropic style content blocks (`[{type:"text",text}]`) or plain values to text. */
export function contentToText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    const parts: string[] = [];
    for (const block of v) {
      const b = rec(block);
      if (!b) {
        if (typeof block === "string") parts.push(block);
        continue;
      }
      if (typeof b.text === "string") parts.push(b.text);
      else if (b.type === "content" && rec(b.content)) parts.push(contentToText([b.content]));
      else if (b.type === "diff" && typeof b.path === "string") parts.push(`diff ${b.path}`);
      else if (b.type === "image") parts.push("[image]");
    }
    return parts.join("\n");
  }
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** Applies the server-side size caps (detail/result ≤ 4000, args ≤ 2000, title ≤ 200). */
export function capTraceStep<T extends AgentTraceStep>(step: T): T {
  const out = { ...step };
  out.title = oneLine(out.title || out.kind, TRACE_TITLE_MAX) || out.kind;
  if (out.detail !== undefined) out.detail = clip(out.detail, TRACE_TEXT_MAX);
  if (out.result !== undefined) out.result = clip(out.result, TRACE_TEXT_MAX);
  if (out.args !== undefined) out.args = clip(out.args, TRACE_ARGS_MAX);
  if (out.toolName !== undefined) out.toolName = clip(out.toolName, 120);
  return out;
}

function makeNonce(): string {
  return Math.random().toString(36).slice(2, 8);
}

/** Display name for a tool: strips the ANNA MCP namespace (`mcp__anna__anna_x` / `mcp__anna_worker__anna_x` → `anna_x`). */
export function prettyToolName(name: string): string {
  return name
    .replace(/^mcp__anna(?:_worker)?__/, "")
    .replace(/^mcp__([^_]+(?:_[^_]+)*?)__/, "$1.");
}

// ============================================================================
// Claude Code stream-json
// ============================================================================

function claudeToolTitle(name: string, input: unknown): string {
  const i = rec(input) ?? {};
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = str(i[k]).trim();
      if (v) return v;
    }
    return "";
  };
  let detail = "";
  switch (name) {
    case "Bash":
    case "PowerShell":
      detail = pick("description", "command");
      break;
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      detail = pick("file_path", "notebook_path");
      break;
    case "Glob":
    case "Grep":
      detail = pick("pattern");
      break;
    case "WebFetch":
      detail = pick("url");
      break;
    case "WebSearch":
      detail = pick("query");
      break;
    case "Task":
    case "Agent":
      detail = pick("description");
      break;
    default:
      break;
  }
  const short = prettyToolName(name);
  return oneLine(detail ? `${short}: ${detail}` : short, TRACE_TITLE_MAX);
}

export class ClaudeTraceExtractor {
  private readonly nonce = makeNonce();
  private readonly tools = new Map<string, AgentTraceStep>();
  private readonly seenThoughts = new Set<string>();
  private thoughtCounter = 0;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Feed one parsed stream-json object; returns the trace steps it produced (possibly none). */
  public handle(obj: Record<string, unknown>): AgentTraceStep[] {
    const out: AgentTraceStep[] = [];
    const msg = rec(obj.message);
    if (!msg || !Array.isArray(msg.content)) return out;

    if (obj.type === "assistant") {
      const msgId = str(msg.id);
      for (const block of msg.content) {
        const b = rec(block);
        if (!b) continue;
        if (b.type === "thinking") {
          const text = str(b.thinking).trim();
          if (!text) continue; // redacted / omitted thinking carries no summary
          const key = `${msgId}\u0000${text}`;
          if (this.seenThoughts.has(key)) continue;
          this.seenThoughts.add(key);
          this.thoughtCounter++;
          out.push({
            id: `cl-${this.nonce}-th-${this.thoughtCounter}`,
            ts: this.now(),
            kind: "thought",
            title: "Thinking",
            detail: text,
          });
        } else if (b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") {
          if (this.tools.has(b.id)) continue;
          const step: AgentTraceStep = {
            id: b.id,
            ts: this.now(),
            kind: "tool",
            title: claudeToolTitle(b.name, b.input),
            toolName: b.name,
            args: summarizeArgs(b.input),
            status: "running",
          };
          this.tools.set(b.id, step);
          out.push(step);
        }
      }
      return out;
    }

    if (obj.type === "user") {
      for (const block of msg.content) {
        const b = rec(block);
        if (!b || b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        const started = this.tools.get(b.tool_use_id);
        if (started && started.status !== "running") continue;
        const now = this.now();
        const base: AgentTraceStep = started ?? {
          id: b.tool_use_id,
          ts: now,
          kind: "tool",
          title: "tool",
          toolName: "tool",
        };
        const done: AgentTraceStep = {
          ...base,
          status: b.is_error === true ? "error" : "ok",
          result: clip(contentToText(b.content), TRACE_TEXT_MAX),
          durationMs: Math.max(0, now - base.ts),
        };
        this.tools.set(b.tool_use_id, done);
        out.push(done);
      }
    }
    return out;
  }
}

// ============================================================================
// Codex `exec --json`
// ============================================================================

function codexReasoningTitle(text: string): string {
  const m = /^\s*\*\*(.+?)\*\*/.exec(text);
  return m?.[1] ? oneLine(m[1], 120) : "Thinking";
}

export class CodexTraceExtractor {
  private readonly nonce = makeNonce();
  private readonly steps = new Map<string, AgentTraceStep>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  public handle(obj: Record<string, unknown>): AgentTraceStep[] {
    const evType = str(obj.type);
    if (evType !== "item.started" && evType !== "item.updated" && evType !== "item.completed") return [];
    const item = rec(obj.item);
    if (!item) return [];
    const rawId = str(item.id) || `${str(item.type)}-${this.steps.size}`;
    const id = `cx-${this.nonce}-${rawId}`;
    const prev = this.steps.get(id);
    if (prev && prev.status && prev.status !== "running") return []; // already finalized
    const now = this.now();
    const ts = prev?.ts ?? now;
    const completed = evType === "item.completed";
    const itemStatus = str(item.status);

    let step: AgentTraceStep | null = null;
    switch (item.type) {
      case "reasoning": {
        const text = str(item.text).trim();
        if (!completed || !text) return [];
        step = { id, ts, kind: "thought", title: codexReasoningTitle(text), detail: text };
        break;
      }
      case "command_execution": {
        const command = str(item.command);
        const exitCode = typeof item.exit_code === "number" ? item.exit_code : null;
        const failed = itemStatus === "failed" || itemStatus === "declined" || (exitCode !== null && exitCode !== 0);
        const output = str(item.aggregated_output);
        step = {
          id,
          ts,
          kind: "tool",
          title: oneLine(`Shell: ${command}`, TRACE_TITLE_MAX),
          toolName: "shell",
          args: summarizeArgs(command),
          status: completed ? (failed ? "error" : "ok") : "running",
        };
        if (completed) {
          const head = exitCode !== null && exitCode !== 0 ? `exit ${exitCode}\n` : itemStatus === "declined" ? "declined\n" : "";
          step.result = clip(`${head}${output}`.trim(), TRACE_TEXT_MAX);
        }
        break;
      }
      case "mcp_tool_call": {
        const server = str(item.server);
        const tool = str(item.tool) || "mcp_tool";
        const err = rec(item.error);
        const failed = itemStatus === "failed" || Boolean(err);
        step = {
          id,
          ts,
          kind: "tool",
          title: server && server !== "anna" && server !== "anna_worker" ? `${server}.${tool}` : tool,
          toolName: tool,
          args: summarizeArgs(item.arguments),
          status: completed ? (failed ? "error" : "ok") : "running",
        };
        if (completed) {
          const result = rec(item.result);
          const text = err
            ? str(err.message)
            : result
              ? contentToText(result.content) || contentToText(result.structured_content)
              : "";
          step.result = clip(text, TRACE_TEXT_MAX);
        }
        break;
      }
      case "file_change": {
        const changes = Array.isArray(item.changes) ? item.changes.map(rec).filter(Boolean) : [];
        const paths = changes.map((c) => `${str(c!.kind) || "update"} ${str(c!.path)}`.trim());
        step = {
          id,
          ts,
          kind: "tool",
          title: oneLine(`Edit: ${changes.map((c) => str(c!.path)).join(", ") || "files"}`, TRACE_TITLE_MAX),
          toolName: "apply_patch",
          args: summarizeArgs(paths.join("\n")),
          status: completed ? (itemStatus === "failed" ? "error" : "ok") : "running",
        };
        if (completed) step.result = itemStatus === "failed" ? "patch failed" : paths.join("\n");
        break;
      }
      case "web_search": {
        const query = str(item.query);
        step = {
          id,
          ts,
          kind: "tool",
          title: oneLine(`Search: ${query}`, TRACE_TITLE_MAX),
          toolName: "web_search",
          args: summarizeArgs(query),
          status: completed ? (itemStatus === "failed" ? "error" : "ok") : "running",
        };
        break;
      }
      case "todo_list": {
        const items = Array.isArray(item.items) ? item.items.map(rec).filter(Boolean) : [];
        const lines = items.map((t) => `${t!.completed === true ? "[x]" : "[ ]"} ${str(t!.text)}`);
        step = { id, ts, kind: "info", title: "Plan", detail: lines.join("\n") };
        break;
      }
      case "error": {
        const message = str(item.message);
        if (!message) return [];
        step = { id, ts, kind: "warn", title: oneLine(message, 120), detail: message };
        break;
      }
      default:
        return [];
    }
    if (step.kind === "tool" && step.status !== "running") {
      step.durationMs = prev ? Math.max(0, now - ts) : undefined;
      if (step.durationMs === undefined) delete step.durationMs;
    }
    if (step.result === undefined) delete step.result;
    if (step.args === undefined) delete step.args;
    this.steps.set(id, step);
    return [step];
  }
}

// ============================================================================
// ACP (`session/update` notifications, prompt phase only)
// ============================================================================

const THOUGHT_REEMIT_MS = 250;

interface OpenThought {
  step: AgentTraceStep;
  messageId: string;
  lastEmitAt: number;
  lastChunkAt: number;
  dirty: boolean;
}

function acpToolTitle(title: string): string {
  const mcp = /^MCP Tool (\S+)$/i.exec(title.trim());
  return mcp?.[1] ?? title;
}

function acpToolName(update: Record<string, unknown>): string {
  const title = str(update.title);
  const mcp = /^MCP Tool (\S+)$/i.exec(title.trim());
  if (mcp?.[1]) return mcp[1];
  const rawInput = rec(update.rawInput);
  if (rawInput && typeof rawInput.ToolName === "string" && rawInput.ToolName) return rawInput.ToolName;
  return str(update.name) || str(update.kind) || "tool";
}

function acpResultText(update: Record<string, unknown>): string {
  if (update.rawOutput !== undefined && update.rawOutput !== null) return contentToText(update.rawOutput);
  if (Array.isArray(update.content)) return contentToText(update.content);
  return "";
}

export class AcpTraceExtractor {
  private readonly nonce = makeNonce();
  private readonly tools = new Map<string, AgentTraceStep>();
  private thought: OpenThought | null = null;
  private thoughtCounter = 0;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Feed one `session/update` `update` object (caller guarantees prompt phase). */
  public handle(update: Record<string, unknown>): AgentTraceStep[] {
    const kind = str(update.sessionUpdate);
    switch (kind) {
      case "agent_thought_chunk":
        return this.onThoughtChunk(update);
      case "agent_message_chunk":
        return this.closeThought();
      case "tool_call":
      case "tool_call_update":
        return [...this.closeThought(), ...this.onTool(update)];
      default:
        // usage_update / available_commands_update / config_option_update never split a thought block
        return [];
    }
  }

  /** Closes any open thought block and finalizes residual running tools (call once the prompt finishes). */
  public flush(): AgentTraceStep[] {
    const out = this.closeThought();
    const now = this.now();
    for (const [id, step] of this.tools) {
      if (step.kind === "tool" && step.status === "running") {
        const finalized: AgentTraceStep = {
          ...step,
          status: "ok",
          durationMs: Math.max(0, now - step.ts),
        };
        this.tools.set(id, finalized);
        out.push({ ...finalized });
      }
    }
    return out;
  }

  private onThoughtChunk(update: Record<string, unknown>): AgentTraceStep[] {
    const content = rec(update.content);
    const text = content?.type === "text" ? str(content.text) : "";
    if (!text) return [];
    const messageId = str(update.messageId);
    const out: AgentTraceStep[] = [];
    if (this.thought && this.thought.messageId !== messageId) out.push(...this.closeThought());
    const now = this.now();
    if (!this.thought) {
      this.thoughtCounter++;
      this.thought = {
        step: {
          id: `acp-${this.nonce}-th-${this.thoughtCounter}`,
          ts: now,
          kind: "thought",
          title: "Thinking",
          detail: text,
        },
        messageId,
        lastEmitAt: now,
        lastChunkAt: now,
        dirty: false,
      };
      out.push({ ...this.thought.step });
      return out;
    }
    const t = this.thought;
    t.step = { ...t.step, detail: `${t.step.detail ?? ""}${text}` };
    t.lastChunkAt = now;
    if (now - t.lastEmitAt >= THOUGHT_REEMIT_MS) {
      t.lastEmitAt = now;
      t.dirty = false;
      out.push({ ...t.step, durationMs: Math.max(0, now - t.step.ts) });
    } else {
      t.dirty = true;
    }
    return out;
  }

  private closeThought(): AgentTraceStep[] {
    const t = this.thought;
    this.thought = null;
    if (!t || !t.dirty) return [];
    return [{ ...t.step, durationMs: Math.max(0, t.lastChunkAt - t.step.ts) }];
  }

  private onTool(update: Record<string, unknown>): AgentTraceStep[] {
    const id = str(update.toolCallId);
    if (!id) return [];
    const existing = this.tools.get(id);
    if (existing && existing.status !== "running") return []; // already finalized
    const now = this.now();
    const status = str(update.status);
    const title = str(update.title);
    const step: AgentTraceStep = existing
      ? { ...existing }
      : {
          id,
          ts: now,
          kind: "tool",
          title: acpToolTitle(title) || "tool",
          toolName: acpToolName(update),
          status: "running",
        };
    if (!step.args) {
      const args = summarizeArgs(update.rawInput ?? update.args);
      if (args) step.args = args;
    }
    const terminal = isTerminalToolStatus(status);
    if (terminal) {
      step.status = isErrorToolStatus(status) ? "error" : "ok";
      const result = acpResultText(update);
      if (result) step.result = clip(result, TRACE_TEXT_MAX);
      step.durationMs = Math.max(0, now - step.ts);
    }
    this.tools.set(id, step);
    // Emit on first sight and on completion; pending/in_progress chatter in between is dropped.
    if (!existing || terminal) return [{ ...step }];
    return [];
  }
}
