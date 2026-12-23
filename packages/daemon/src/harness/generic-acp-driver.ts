/**
 * Generic native ACP v1 stdio CLI driver reusing ANNA's shared `AcpStdioDriver`
 * (warm session pool, per-session HTTP MCP injection, readOnly guard, tool-safe steer,
 * structured trace extraction, and bounded self-heal).
 *
 * Used by all native ACP Coding CLIs:
 * - Grok Build (`grok agent stdio`)
 * - Devin CLI (`devin acp`)
 * - Oh My Pi (`omp acp`)
 * - Gemini CLI (`gemini --acp`)
 * - Qwen Code (`qwen --acp`)
 * - Kimi Code (`kimi acp`)
 */
import type { CliDriverId } from "@anna/shared";
import { AcpStdioDriver, type AcpStdioDriverOptions } from "./acp-driver.ts";
import type {
  AgentTurnDriver,
  AgentTurnRequest,
  AgentTurnResult,
  WarmSessionReloadResult,
} from "./driver.interface.ts";

export class GenericAcpCliDriver implements AgentTurnDriver {
  public readonly id: CliDriverId;
  private readonly acpArgs: readonly string[];
  private readonly acp: AcpStdioDriver;

  constructor(id: CliDriverId, acpArgs: readonly string[], opts?: AcpStdioDriverOptions) {
    this.id = id;
    this.acpArgs = [...acpArgs];
    this.acp = new AcpStdioDriver(opts);
  }

  /** Warm ACP session pool (exposed for diagnostics & tests). */
  public get acpPool() {
    return this.acp.pool;
  }

  public async evictWarmSession(scopeKey: string): Promise<void> {
    await this.acp.evictWarmSession(scopeKey);
  }

  public countHealthyWarmSessions(): number {
    return this.acp.pool.countHealthy();
  }

  public async reloadStaleWarmSessions(
    targetFastshHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    scopePrefix?: string,
  ): Promise<WarmSessionReloadResult> {
    return await this.acp.reloadStaleWarmSessions(targetFastshHash, isScopeRunning, scopePrefix);
  }

  public async reconcileSkillsCatalogHash(
    targetSkillsCatalogHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    opts?: { forceReloadIdle?: boolean },
  ): Promise<WarmSessionReloadResult> {
    return await this.acp.reconcileSkillsCatalogHash(targetSkillsCatalogHash, isScopeRunning, opts);
  }

  public async shutdown(): Promise<void> {
    await this.acp.shutdown();
  }

  public async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    return await this.acp.runAcpTurn(req, [...this.acpArgs]);
  }
}
