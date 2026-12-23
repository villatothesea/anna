/**
 * Warm ACP agent processes (`agy acp`): one live process + ACP connection + sessionId per
 * (scopeKey, cli, cwd). The next turn of the same conversation only sends `session/prompt` — no respawn,
 * no `initialize`, no `session/load` replay — so the agent's prompt cache stays hot.
 *
 * Lifecycle / eviction (graceful: end stdin → bounded wait → kill the private JobObject guard):
 * - idle timeout (default 15 min; `ANNA_ACP_POOL_IDLE_MS` or the pool option overrides it)
 * - config change: executable / args / cwd / model / thinking / permission mode / MCP origin / env
 * - another CLI or config for the same scope (the old entry is killed before the new one is created)
 * - the orchestrator's persisted sid no longer matches the warm session (reset / switched)
 * - process exit or protocol (connection) error
 * - an abort that does not settle within the grace period after `session/cancel`
 * - daemon stop (`closeAll()`)
 * `sessionMode: "fresh"` turns never reach the pool (orchestrators don't set `sessionScopeKey`).
 */
import type { ClientConnection } from "@agentclientprotocol/sdk";
import type { ThinkingLevel } from "@anna/shared";
import type { AgentTurnRequest, McpSessionLease } from "./driver.interface.ts";
import { resolveWindowsCliExecutable } from "../cli-supply/registry.ts";
import { JsonlStore } from "./jsonl-store.ts";
import type { ProcessTreeRegistry } from "./win32-job.ts";

let acpSdkPromise: Promise<typeof import("@agentclientprotocol/sdk")> | null = null;
function loadAcpSdk(): Promise<typeof import("@agentclientprotocol/sdk")> {
  if (!acpSdkPromise) {
    acpSdkPromise = import("@agentclientprotocol/sdk");
  }
  return acpSdkPromise;
}

export const DEFAULT_ACP_POOL_IDLE_MS = 3 * 60_000;
export const ANNA_ACP_POOL_IDLE_MS = 5 * 60_000;
const MAX_IDLE_WORKER_ACP_PROCESSES = 1;
const EXIT_WAIT_MS = 3000;
const STDERR_TAIL_MAX = 8192;

export type AcpPhase = "setup" | "replay" | "prompt" | "done";

type PermissionParams = {
  sessionId?: string;
  toolCall?: { title?: string | null } & Record<string, unknown>;
  options: Array<{ optionId: string; kind: string; name?: string }>;
};
export type PermissionOutcome =
  | { outcome: { outcome: "selected"; optionId: string } }
  | { outcome: { outcome: "cancelled" } };

/** Per-turn handlers. A pooled connection routes its notifications / requests to the CURRENT sink. */
export interface AcpTurnSink {
  phase: AcpPhase;
  onUpdate: (params: { sessionId?: string; update: Record<string, unknown> }) => void;
  onPermission: (params: PermissionParams) => Promise<PermissionOutcome>;
  /** Called on incremental stderr/activity chunks during an active turn to refresh liveness heartbeat. */
  onActivity?: (source: "stderr" | "thought" | "tool") => void;
}

/** One spawned ACP agent process with its open client connection. */
export class AcpAgentProcess {
  public readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  public readonly conn: ClientConnection;
  public readonly privateGuardKey: string;
  public readonly registry: ProcessTreeRegistry;
  public readonly pid: number;
  public sink: AcpTurnSink | null = null;
  public sessionId: string | null = null;
  /** Actual model ID active on this ACP session (honestly reported; never a rejected/unapplied guess). */
  public effectiveModelId: string | null = null;
  /** Actual thinking level active on this ACP session (null when unset or unsupported). */
  public effectiveThinkingLevel: ThinkingLevel | null = null;
  public initialized = false;
  public caps: { loadSession?: boolean; mcpCapabilities?: { http?: boolean } } = {};
  public exited = false;
  public writeBroken = false;
  public exitCode: number | null = null;
  public readonly exitedPromise: Promise<number>;
  /** Mutable: pooled turns of one scope share the process but log into the current turn's file. */
  public rawLogPath: string;
  public stderrTail = "";
  public lease: McpSessionLease | null = null;
  private closing: Promise<void> | null = null;
  private readonly stderrDone: Promise<void>;

  private safeEndStdin(): void {
    try {
      void Promise.resolve(this.proc.stdin.end()).catch(() => {});
    } catch {
      // ignore EPIPE / already closed stdin
    }
  }

  public static async create(
    req: AgentTurnRequest,
    acpArgs: string[],
    permissionMode: string,
  ): Promise<AcpAgentProcess> {
    const sdk = await loadAcpSdk();
    return new AcpAgentProcess(req, acpArgs, permissionMode, sdk);
  }

  constructor(
    req: AgentTurnRequest,
    acpArgs: string[],
    permissionMode: string,
    sdk: typeof import("@agentclientprotocol/sdk"),
  ) {
    const { cmd } = resolveWindowsCliExecutable(req.executablePath, acpArgs);
    const proc = Bun.spawn(cmd, {
      cwd: req.cwd,
      env: { ...req.env, ANNA_PERMISSION_MODE: permissionMode },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    this.proc = proc;
    this.pid = proc.pid;
    this.registry = req.processRegistry;
    // Private guard (attached first, while its job is still empty) lets eviction reap the agent's whole
    // descendant tree without touching other processes under the caller's guard key.
    this.privateGuardKey = `${req.processGuardKey}::acp:${proc.pid}`;
    req.processRegistry.attach(this.privateGuardKey, proc.pid);
    req.processRegistry.attach(req.processGuardKey, proc.pid);
    this.rawLogPath = req.rawLogPath;
    this.exitedPromise = proc.exited.then((code) => {
      this.exited = true;
      this.exitCode = code;
      return code;
    });

    // Drain stderr concurrently (sequential draining can deadlock on a full pipe); keep a bounded tail.
    this.stderrDone = (async () => {
      const dec = new TextDecoder();
      let lastStderrActivityAt = 0;
      try {
        for await (const chunk of proc.stderr) {
          const decoded = dec.decode(chunk, { stream: true });
          this.stderrTail = (this.stderrTail + decoded).slice(-STDERR_TAIL_MAX);
          if (decoded.trim().length > 0 && this.sink?.phase === "prompt") {
            const now = Date.now();
            if (now - lastStderrActivityAt >= 1_000) {
              lastStderrActivityAt = now;
              try {
                this.sink.onActivity?.("stderr");
              } catch {
                // best-effort heartbeat
              }
            }
          }
        }
      } catch {
        // ignore
      }
    })();

    const writable = new WritableStream<Uint8Array>({
      write: async (chunk) => {
        if (this.exited || this.writeBroken || this.closing !== null) {
          throw new Error("ACP connection closed: process already exited");
        }
        try {
          await Promise.resolve(this.proc.stdin.write(chunk));
          await Promise.resolve(this.proc.stdin.flush());
        } catch (err) {
          this.writeBroken = true;
          const detail = err instanceof Error ? err.message : String(err);
          throw new Error(`ACP connection closed: stdin write failed (${detail})`);
        }
      },
      close: () => {
        this.safeEndStdin();
      },
      abort: () => {
        this.safeEndStdin();
      },
    });

    // Tap stdout into the cold JSONL log while passing bytes through untouched.
    const decoder = new TextDecoder();
    let logBuf = "";
    const jsonl = new JsonlStore();
    const readable = this.proc.stdout.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          logBuf += decoder.decode(chunk, { stream: true });
          const lines = logBuf.split(/\r?\n/);
          logBuf = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim() && this.rawLogPath) jsonl.appendRaw(this.rawLogPath, line.trim());
          }
          controller.enqueue(chunk);
        },
      }),
    );

    const app = sdk
      .client()
      .onRequest("session/request_permission", async (ctx) => {
        const sink = this.sink;
        if (!sink) return { outcome: { outcome: "cancelled" as const } };
        return (await sink.onPermission(ctx.params as unknown as PermissionParams)) as never;
      })
      .onNotification("session/update", (ctx) => {
        const sink = this.sink;
        if (!sink) return; // between turns: nothing to route to
        sink.onUpdate(ctx.params as unknown as { sessionId?: string; update: Record<string, unknown> });
      });
    this.conn = app.connect(sdk.ndJsonStream(writable, readable));
  }

  public get alive(): boolean {
    return !this.exited && !this.writeBroken && !this.conn.signal.aborted && this.closing === null;
  }

  public async stderrText(): Promise<string> {
    if (this.exited) await Promise.race([this.stderrDone, Bun.sleep(200)]);
    return this.stderrTail.trim();
  }

  /** Graceful close: end stdin, bounded wait, then reap the private guard (whole tree). Idempotent. */
  public close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closing = (async () => {
      this.sink = null;
      this.safeEndStdin();
      // `agy acp` keeps serving after EOF on some builds: bound the wait, then reap the whole tree.
      await Promise.race([this.exitedPromise, Bun.sleep(EXIT_WAIT_MS)]);
      try {
        this.conn.close();
      } catch {
        // ignore
      }
      await this.registry.kill(this.privateGuardKey).catch(() => {});
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      await Promise.race([this.exitedPromise, Bun.sleep(1000)]);
      const lease = this.lease;
      this.lease = null;
      try {
        lease?.release();
      } catch {
        // ignore
      }
    })();
    return this.closing;
  }

  /** Immediate hard kill (abort that did not settle). Reaps the private JobObject tree so stdio closes promptly on Windows. */
  public hardKill(): void {
    this.writeBroken = true;
    this.safeEndStdin();
    try {
      this.proc.kill();
    } catch {
      // ignore
    }
    void this.registry.kill(this.privateGuardKey).catch(() => {});
  }
}

export interface AcpPoolEntry {
  key: string;
  scopeKey: string;
  configKey: string;
  fastshConfigHash?: string;
  pendingMcpReload?: boolean;
  skillsCatalogHash?: string;
  pendingSkillsReload?: boolean;
  agent: AcpAgentProcess;
  lastUsedAt: number;
  turns: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export class AcpSessionPool {
  private readonly entries = new Map<string, AcpPoolEntry>();
  private readonly locks = new Map<string, Promise<void>>();
  private closed = false;
  public readonly customIdleMs: boolean;
  public idleMs: number;
  public annaIdleMs: number;

  constructor(opts?: { idleMs?: number; annaIdleMs?: number }) {
    const envIdle = Number(process.env.ANNA_ACP_POOL_IDLE_MS);
    this.customIdleMs = opts?.idleMs !== undefined || (Number.isFinite(envIdle) && envIdle > 0);
    this.idleMs =
      opts?.idleMs ?? (Number.isFinite(envIdle) && envIdle > 0 ? envIdle : DEFAULT_ACP_POOL_IDLE_MS);
    this.annaIdleMs = opts?.annaIdleMs ?? (this.customIdleMs ? this.idleMs : ANNA_ACP_POOL_IDLE_MS);
  }

  public static keyOf(scopeKey: string, cli: string, cwd: string): string {
    return `${scopeKey}|${cli}|${cwd}`;
  }

  public get size(): number {
    return this.entries.size;
  }

  public get isClosed(): boolean {
    return this.closed;
  }

  public get(key: string): AcpPoolEntry | null {
    const e = this.entries.get(key) ?? null;
    if (!e) return null;
    const leaseDead = Boolean(e.agent.lease?.isAlive && !e.agent.lease.isAlive());
    if (!e.agent.alive || leaseDead) {
      this.entries.delete(key);
      void this.disposeEntry(e);
      return null;
    }
    return e;
  }

  /** Sweeps any dead / expired-lease warm entries and returns the count of healthy pooled sessions. */
  public countHealthy(): number {
    let healthy = 0;
    for (const [key, e] of [...this.entries.entries()]) {
      const leaseDead = Boolean(e.agent.lease?.isAlive && !e.agent.lease.isAlive());
      if (!e.agent.alive || leaseDead) {
        this.entries.delete(key);
        void this.disposeEntry(e);
      } else {
        healthy += 1;
      }
    }
    return healthy;
  }

  public list(): AcpPoolEntry[] {
    return [...this.entries.values()];
  }

  /** PIDs of live pooled agents (tests / diagnostics). */
  public pids(): number[] {
    return this.list().map((e) => e.agent.pid);
  }

  public add(entry: AcpPoolEntry): void {
    this.entries.set(entry.key, entry);
    // Process exit / connection loss → drop the entry (next turn cold-starts with session/load).
    void entry.agent.exitedPromise.then(() => this.evict(entry, "process exited")).catch(() => {});
    void entry.agent.conn.closed
      .then(
        () => this.evict(entry, "connection closed"),
        () => this.evict(entry, "connection error"),
      )
      .catch(() => {});
  }

  public touch(entry: AcpPoolEntry): void {
    entry.lastUsedAt = Date.now();
    this.disarm(entry);
    if (this.closed || !this.entries.has(entry.key)) return;
    const isAnnaScope = entry.scopeKey === "anna:global" || entry.scopeKey.startsWith("anna:");
    const timeoutMs = isAnnaScope ? this.annaIdleMs : this.idleMs;
    entry.idleTimer = setTimeout(() => void this.evict(entry, "idle timeout"), timeoutMs);
    (entry.idleTimer as { unref?: () => void }).unref?.();
    if (!isAnnaScope) {
      this.evictExcessIdleWorkers(entry.key);
    }
  }

  private evictExcessIdleWorkers(keepKey: string): void {
    const idleWorkers = this.list()
      .filter(
        (e) =>
          e.key !== keepKey &&
          !e.scopeKey.startsWith("anna:") &&
          e.agent.sink === null &&
          e.idleTimer !== null,
      )
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    while (idleWorkers.length >= MAX_IDLE_WORKER_ACP_PROCESSES) {
      const oldest = idleWorkers.shift();
      if (oldest) {
        void this.evict(oldest, "idle worker pool cap");
      }
    }
  }

  public disarm(entry: AcpPoolEntry): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }

  /** Removes the entry (if still current) and closes its process gracefully. */
  public async evict(entry: AcpPoolEntry, _reason: string): Promise<void> {
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    await this.disposeEntry(entry);
  }

  /** Evicts every entry of `scopeKey` except `keepKey` (CLI / cwd switch for the same conversation). */
  public async evictScope(scopeKey: string, keepKey?: string): Promise<void> {
    const victims = this.list().filter((e) => e.scopeKey === scopeKey && e.key !== keepKey);
    await Promise.all(victims.map((e) => this.evict(e, "scope switched")));
  }

  /**
   * Reconciles pooled warm agents against `targetFastshHash`:
   * - Running scopes are NEVER interrupted; they are flagged `pendingMcpReload = true` for next wake.
   * - Idle scopes with a mismatched `fastshConfigHash` (or `pendingMcpReload`) are gracefully closed
   *   so their next turn re-spawns with `session/load(externalSid)` and the latest MCP servers.
   */
  public async reloadStaleSessions(
    targetFastshHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    scopePrefix?: string,
  ): Promise<{ reloadedScopeKeys: string[]; markedRunningScopeKeys: string[] }> {
    const reloadedScopeKeys: string[] = [];
    const markedRunningScopeKeys: string[] = [];
    const toEvict: AcpPoolEntry[] = [];

    for (const entry of this.list()) {
      if (scopePrefix && !entry.scopeKey.startsWith(scopePrefix)) continue;
      const stale = entry.pendingMcpReload === true || entry.fastshConfigHash !== targetFastshHash;
      if (!stale) continue;
      if (isScopeRunning(entry.scopeKey)) {
        entry.pendingMcpReload = true;
        markedRunningScopeKeys.push(entry.scopeKey);
      } else {
        toEvict.push(entry);
        reloadedScopeKeys.push(entry.scopeKey);
      }
    }

    if (toEvict.length > 0) {
      await Promise.all(toEvict.map((e) => this.evict(e, "fastsh config changed")));
    }
    return { reloadedScopeKeys, markedRunningScopeKeys };
  }

  /**
   * Reconciles pooled warm agents against `targetSkillsCatalogHash`:
   * - Running scopes are NEVER interrupted; flagged `pendingSkillsReload = true` for next wake.
   * - Idle scopes with a mismatched `skillsCatalogHash` (or when `forceReloadIdle` is set)
   *   are gracefully closed so next wake resumes via `session/load` and reloads the skills index.
   */
  public async reconcileSkillsCatalogHash(
    targetSkillsCatalogHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    opts?: { forceReloadIdle?: boolean },
  ): Promise<{ reloadedScopeKeys: string[]; markedRunningScopeKeys: string[] }> {
    const reloadedScopeKeys: string[] = [];
    const markedRunningScopeKeys: string[] = [];
    const toEvict: AcpPoolEntry[] = [];

    for (const entry of this.list()) {
      const stale =
        Boolean(opts?.forceReloadIdle) ||
        entry.pendingSkillsReload === true ||
        (entry.skillsCatalogHash !== undefined &&
          entry.skillsCatalogHash !== targetSkillsCatalogHash);
      if (!stale) continue;
      if (isScopeRunning(entry.scopeKey)) {
        entry.pendingSkillsReload = true;
        markedRunningScopeKeys.push(entry.scopeKey);
      } else {
        toEvict.push(entry);
        reloadedScopeKeys.push(entry.scopeKey);
      }
    }

    if (toEvict.length > 0) {
      await Promise.all(toEvict.map((e) => this.evict(e, "skills catalog changed")));
    }
    return { reloadedScopeKeys, markedRunningScopeKeys };
  }

  /** Evicts everything (keeps the pool usable). */
  public async evictAll(): Promise<void> {
    const all = this.list();
    this.entries.clear();
    await Promise.all(all.map((e) => this.disposeEntry(e)));
  }

  /** Daemon stop: evict all and refuse new entries. */
  public async closeAll(): Promise<void> {
    this.closed = true;
    await this.evictAll();
  }

  /**
   * Serializes turns per pool key. Resolves `null` without running `fn` when `signal` aborts while
   * waiting for an earlier turn of the same conversation.
   */
  public async withLock<T>(key: string, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T | null> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => {
      release = r;
    });
    const chained = prev.then(() => mine);
    this.locks.set(key, chained);
    try {
      if (signal) {
        const abortedWhileWaiting = await Promise.race([
          prev.then(() => false),
          new Promise<boolean>((resolve) => {
            if (signal.aborted) resolve(true);
            else signal.addEventListener("abort", () => resolve(true), { once: true });
          }),
        ]);
        // Releasing our slot early is safe: the next waiter chains on `prev` as well.
        if (abortedWhileWaiting) return null;
      } else {
        await prev;
      }
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === chained) {
        void chained.then(() => {
          if (this.locks.get(key) === chained) this.locks.delete(key);
        });
      }
    }
  }

  private async disposeEntry(entry: AcpPoolEntry): Promise<void> {
    this.disarm(entry);
    await entry.agent.close();
  }
}
