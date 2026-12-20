import type { CliDriverId } from "@anna/shared";
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";
import type { CliSupplyRegistry } from "../cli-supply/registry.ts";
import type { AgentTraceStep, AgentTurnDriver, AgentTurnRequest, AgentTurnResult } from "./driver.interface.ts";
import { makeLog } from "./driver.interface.ts";
import { ClaudeCliDriver } from "./claude-driver.ts";
import { CodexCliDriver } from "./codex-driver.ts";
import { OpenCodeCliDriver } from "./opencode-driver.ts";
import { AgyCliDriver } from "./agy-driver.ts";
import { JsonlStore } from "./jsonl-store.ts";

export type FixtureTurnHandler = (req: AgentTurnRequest) => Promise<AgentTurnResult> | AgentTurnResult;

/**
 * Deterministic test-only driver explicitly injected in automated contract tests
 * (production always uses real local CLI drivers).
 */
export class ContractFixtureCliDriver implements AgentTurnDriver {
  public readonly id: CliDriverId;
  private readonly handler?: FixtureTurnHandler;
  private readonly jsonl = new JsonlStore();
  private counter = 0;
  /** When true, every turn also emits deterministic structured trace steps (see {@link emitFixtureTrace}). */
  private readonly emitTrace: boolean;

  constructor(id: CliDriverId, handler?: FixtureTurnHandler, options?: { emitTrace?: boolean }) {
    this.id = id;
    this.handler = handler;
    this.emitTrace = options?.emitTrace === true;
  }

  /**
   * Deterministic trace for contract tests: one thought, one MCP tool (running → ok), one failing
   * shell tool with an oversized result (exercises size caps) and one tool left running (finalized
   * by the orchestrator when the turn ends).
   */
  private emitFixtureTrace(req: AgentTurnRequest, sid: string): void {
    const base = `fx-${this.id}-${sid}-${this.counter}`;
    const t0 = Date.now();
    const emit = (item: AgentTraceStep) => req.onEvent({ type: "trace", item });
    emit({ id: `${base}-th`, ts: t0, kind: "thought", title: "Thinking", detail: `Planning: ${req.prompt.slice(0, 80)}` });
    const tool: AgentTraceStep = {
      id: `${base}-mcp`,
      ts: t0,
      kind: "tool",
      title: "anna_list_projects_overview",
      toolName: "anna_list_projects_overview",
      args: "{}",
      status: "running",
    };
    emit(tool);
    emit({ ...tool, status: "ok", result: '{"projects":[]}', durationMs: 3 });
    emit({
      id: `${base}-sh`,
      ts: t0 + 1,
      kind: "tool",
      title: "Shell: false",
      toolName: "shell",
      args: "x".repeat(5000),
      status: "error",
      result: "E".repeat(9000),
      durationMs: 1,
    });
    emit({ id: `${base}-dangling`, ts: t0 + 2, kind: "tool", title: "Read: README.md", toolName: "Read", status: "running" });
  }

  public async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    if (this.handler) {
      return await this.handler(req);
    }

    this.counter++;
    const sid = req.forkFromSid
      ? `${this.id}-fork-${this.counter}`
      : req.externalSid ?? `${this.id}-sid-${this.counter}`;

    req.onEvent({ type: "session_id", sessionId: sid });
    req.onEvent({ type: "log", log: makeLog("acp", `[${this.id}] started turn #${this.counter}`) });
    if (this.emitTrace) this.emitFixtureTrace(req, sid);

    const reply = `[${this.id.toUpperCase()} sid=${sid}] 已收到指令：${req.prompt.slice(0, 120)}`;
    const mid = Math.ceil(reply.length / 2);
    const chunks = [reply.slice(0, mid), reply.slice(mid)];
    for (const part of chunks) {
      if (req.signal?.aborted) {
        return { text: "", externalSid: sid, costUsd: 0, exitCode: 130, aborted: true };
      }
      req.onEvent({ type: "delta", text: part });
      this.jsonl.appendObject(req.rawLogPath, { cli: this.id, type: "delta", text: part });
    }

    const costUsd = 0.002;
    req.onEvent({ type: "cost", costUsd });
    req.onEvent({ type: "log", log: makeLog("ok", `[${this.id}] turn completed`) });
    return {
      text: reply,
      externalSid: sid,
      costUsd,
      exitCode: 0,
      aborted: false,
    };
  }
}

export class DriverFactory {
  private readonly registry: CliSupplyRegistry;
  private readonly realDrivers: Record<CliDriverId, AgentTurnDriver>;
  private readonly overrides = new Map<CliDriverId, AgentTurnDriver>();

  constructor(registry: CliSupplyRegistry) {
    this.registry = registry;
    this.realDrivers = {
      claude: new ClaudeCliDriver(),
      codex: new CodexCliDriver(),
      opencode: new OpenCodeCliDriver(),
      antigravity: new AgyCliDriver(),
    };
  }

  /**
   * Explicitly override a driver (used only by automated tests via ContractFixtureCliDriver).
   */
  public setDriverOverride(cli: CliDriverId, driver: AgentTurnDriver | null): void {
    if (driver) {
      this.overrides.set(cli, driver);
    } else {
      this.overrides.delete(cli);
    }
  }

  public hasDriverOverride(cli: CliDriverId): boolean {
    return this.overrides.has(cli);
  }

  /** Evicts any warm pooled session for the given scopeKey across all drivers (e.g. after 80k distillation). */
  public async evictWarmSession(scopeKey: string): Promise<void> {
    const drivers = new Set<AgentTurnDriver>([...Object.values(this.realDrivers), ...this.overrides.values()]);
    await Promise.all(
      [...drivers].map((d) => (d.evictWarmSession ? d.evictWarmSession(scopeKey).catch(() => {}) : Promise.resolve())),
    );
  }

  /** Sweeps dead / expired-lease warm sessions across all drivers and returns the live count. */
  public countHealthyWarmSessions(): number {
    const drivers = new Set<AgentTurnDriver>([...Object.values(this.realDrivers), ...this.overrides.values()]);
    let total = 0;
    for (const d of drivers) {
      if (d.countHealthyWarmSessions) {
        total += d.countHealthyWarmSessions();
      }
    }
    return total;
  }

  /** Reconciles stale warm pooled sessions across all drivers without interrupting running scopes. */
  public async reloadStaleWarmSessions(
    targetFastshHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    scopePrefix?: string,
  ): Promise<{ reloadedScopeKeys: string[]; markedRunningScopeKeys: string[] }> {
    const drivers = new Set<AgentTurnDriver>([...Object.values(this.realDrivers), ...this.overrides.values()]);
    const reloaded = new Set<string>();
    const markedRunning = new Set<string>();
    await Promise.all(
      [...drivers].map(async (d) => {
        if (!d.reloadStaleWarmSessions) return;
        const res = await d
          .reloadStaleWarmSessions(targetFastshHash, isScopeRunning, scopePrefix)
          .catch(() => ({ reloadedScopeKeys: [], markedRunningScopeKeys: [] }));
        for (const k of res.reloadedScopeKeys) reloaded.add(k);
        for (const k of res.markedRunningScopeKeys) markedRunning.add(k);
      }),
    );
    return {
      reloadedScopeKeys: [...reloaded],
      markedRunningScopeKeys: [...markedRunning],
    };
  }

  /** Reconciles warm pooled sessions against a new Skills catalog hash without interrupting running turns. */
  public async reconcileSkillsCatalogHash(
    targetSkillsCatalogHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    opts?: { forceReloadIdle?: boolean },
  ): Promise<{ reloadedScopeKeys: string[]; markedRunningScopeKeys: string[] }> {
    const drivers = new Set<AgentTurnDriver>([...Object.values(this.realDrivers), ...this.overrides.values()]);
    const reloaded = new Set<string>();
    const markedRunning = new Set<string>();
    await Promise.all(
      [...drivers].map(async (d) => {
        if (!d.reconcileSkillsCatalogHash) return;
        const res = await d
          .reconcileSkillsCatalogHash(targetSkillsCatalogHash, isScopeRunning, opts)
          .catch(() => ({ reloadedScopeKeys: [], markedRunningScopeKeys: [] }));
        for (const k of res.reloadedScopeKeys) reloaded.add(k);
        for (const k of res.markedRunningScopeKeys) markedRunning.add(k);
      }),
    );
    return {
      reloadedScopeKeys: [...reloaded],
      markedRunningScopeKeys: [...markedRunning],
    };
  }

  /** Daemon stop: closes long-lived driver resources (warm ACP session pools → zero leftover agents). */
  public async shutdown(): Promise<void> {
    const drivers = new Set<AgentTurnDriver>([...Object.values(this.realDrivers), ...this.overrides.values()]);
    await Promise.all([...drivers].map((d) => (d.shutdown ? d.shutdown().catch(() => {}) : Promise.resolve())));
  }

  /** The real driver instance for a CLI (ignores test overrides). */
  public getRealDriver(cli: CliDriverId): AgentTurnDriver {
    return this.realDrivers[cli];
  }

  public async resolveDriver(cli: CliDriverId): Promise<{
    driver: AgentTurnDriver;
    executablePath: string;
  }> {
    const override = this.overrides.get(cli);
    if (override) {
      return { driver: override, executablePath: `fixture:${cli}` };
    }

    const supply = await this.registry.getDriver(cli);
    if (!supply || !supply.installed || !supply.executablePath) {
      throw new AnnaRpcError(
        "CLI_UNAVAILABLE",
        `Local CLI '${cli}' is not installed or unavailable on PATH. ${supply?.installHint ?? ""}`,
        JSON_RPC_ERRORS.CLI_UNAVAILABLE,
      );
    }
    return {
      driver: this.realDrivers[cli],
      executablePath: supply.executablePath,
    };
  }
}
