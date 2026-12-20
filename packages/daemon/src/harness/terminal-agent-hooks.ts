/**
 * Wave 3 O-P1-2: Lightweight `ANNA_TERMINAL_ID` Agent Hook Registry.
 *
 * Allows manual CLI runs inside ANNA's built-in `TerminalView` to report `idle | running | needs_input`
 * activity without polluting external system terminals (only fires when `ANNA_TERMINAL_ID` env var is set).
 */
import type { TerminalHookActivityState, TerminalHookStateDTO } from "@anna/shared";

export class TerminalAgentHooksRegistry {
  private readonly states = new Map<string, TerminalHookStateDTO>();

  public reportState(input: {
    terminalId: string;
    state: TerminalHookActivityState;
    label?: string | null;
    subAgentId?: string | null;
    projectId?: string | null;
  }): TerminalHookStateDTO {
    const id = input.terminalId.trim();
    const prev = this.states.get(id);
    const next: TerminalHookStateDTO = {
      terminalId: id,
      state: input.state,
      label: input.label !== undefined ? input.label : (prev?.label ?? null),
      subAgentId: input.subAgentId !== undefined ? input.subAgentId : (prev?.subAgentId ?? null),
      projectId: input.projectId !== undefined ? input.projectId : (prev?.projectId ?? null),
      updatedAt: Date.now(),
    };
    this.states.set(id, next);
    return next;
  }

  public removeTerminal(terminalId: string): boolean {
    return this.states.delete(terminalId.trim());
  }

  public listStates(): TerminalHookStateDTO[] {
    return [...this.states.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Generates the conditional environment block injected ONLY into ANNA-managed PTY terminals. */
  public static buildTerminalEnv(terminalId: string, daemonPort: number): Record<string, string> {
    return {
      ANNA_TERMINAL_ID: terminalId,
      ANNA_TERMINAL_HOOK_URL: `http://127.0.0.1:${daemonPort}/rpc`,
    };
  }
}
