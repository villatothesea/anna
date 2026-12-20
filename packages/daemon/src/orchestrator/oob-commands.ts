/**
 * O-P0-1: Zero-token Out-of-Band (OOB) control commands intercepted in `CommandBus.sendChat`.
 *
 * Supported commands (bypass LLM queue and execute immediately):
 *   - `/stop [all]` (aliases: `/abort`, `/cancel`) — abort active turn; `all` also clears queued messages
 *   - `/pause` — pause target sub-agent or activate safety breaker when on global channel
 *   - `/resume` — resume paused sub-agent or release global breaker
 *   - `/steer <instruction>` — immediately steer the active turn with a new instruction
 *   - `/approve [decisionId] [optionId]` — resolve a pending decision card with recommended/chosen option
 *   - `/reject [decisionId]` (alias: `/deny`) — reject/cancel a pending decision card
 *   - `/status` — zero-token live status summary for the current channel
 *   - `/ports` — zero-token active preview routes & listening ports summary
 */

export type OobCommandName =
  | "stop"
  | "pause"
  | "resume"
  | "steer"
  | "approve"
  | "reject"
  | "status"
  | "ports";

export interface ParsedOobCommand {
  command: OobCommandName;
  rawCommand: string;
  argsText: string;
  tokens: string[];
}

const COMMAND_ALIAS_MAP: Record<string, OobCommandName> = {
  "/stop": "stop",
  "/abort": "stop",
  "/cancel": "stop",
  "/pause": "pause",
  "/resume": "resume",
  "/steer": "steer",
  "/approve": "approve",
  "/reject": "reject",
  "/deny": "reject",
  "/status": "status",
  "/ports": "ports",
};

/**
 * Parses a chat message as an out-of-band control command if it begins with a known `/command`
 * (and has no attachments). Returns `null` for ordinary chat prompts.
 */
export function parseOobCommand(text: string): ParsedOobCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const firstSpace = trimmed.search(/\s/);
  const rawCommand = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
  const command = COMMAND_ALIAS_MAP[rawCommand];
  if (!command) return null;
  const argsText = firstSpace === -1 ? "" : trimmed.slice(firstSpace + 1).trim();
  const tokens = argsText ? argsText.split(/\s+/).filter(Boolean) : [];
  return {
    command,
    rawCommand,
    argsText,
    tokens,
  };
}
