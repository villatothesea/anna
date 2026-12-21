#!/usr/bin/env bun
/**
 * Wave 3 N-P1-2: Standalone Headless `anna` CLI & Live `anna skill get <slug>` Guide Generator.
 *
 * Design invariants:
 * - Machine-readable `--json` output across every subcommand for CI, scripts & external non-MCP CLIs.
 * - Connects to local `annad` loopback RPC endpoint using discovery file (`~/.anna/daemon.json`)
 *   or `ANNA_DAEMON_URL` + `ANNA_AUTH_TOKEN`.
 * - `anna skill get <slug>` dynamically emits version-synchronized orchestration guides directly
 *   from the current binary (zero stale documentation drift).
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ANNA_DAEMON_VERSION, BUILTIN_ORCHESTRATION_SKILLS } from "@anna/shared";

export const ANNA_CLI_VERSION = ANNA_DAEMON_VERSION;

export interface LiveSkillGuideDef {
  slug: string;
  name: string;
  stubMd: string;
  fullGuideMd: string;
}

/** Complete built-in live skill guide registry emitted by `anna skill get <slug>` and `skill.getGuide` RPC. */
export function listLiveSkillGuides(daemonVersion = ANNA_CLI_VERSION): LiveSkillGuideDef[] {
  const busGuide: LiveSkillGuideDef = {
    slug: "anna-bus",
    name: "ANNA Durable Collaboration Bus CLI",
    stubMd: [
      "---",
      "name: anna-bus",
      "description: Durable Run/Dispatch/FIFO ACK/ask --resume collaboration bus commands.",
      "---",
      "",
      "Run `anna skill get anna-bus` for the live version-matched command reference.",
    ].join("\n"),
    fullGuideMd: [
      `# ANNA Collaboration Bus Guide (v${daemonVersion})`,
      "",
      "## Core Commands (all support `--json`)",
      "- `anna bus run-create --project <id> --title <title> [--mode supervised|handoff] [--json]`",
      "- `anna bus dispatch --run <runId> --title <title> --prompt <md> [--profile <id>] [--host <hostId>] [--json]`",
      "- `anna bus check [--run <runId>] [--json]` — list unacknowledged FIFO deliveries",
      "- `anna bus ack --delivery <id> --gen <consumerGeneration> [--json]` — generation-fenced ACK",
      "- `anna bus ask-resume --message <messageId> [--json]` — resume durable blocking Q&A across restarts",
    ].join("\n"),
  };

  const cliGuide: LiveSkillGuideDef = {
    slug: "anna-cli",
    name: "ANNA Headless CLI Reference",
    stubMd: [
      "---",
      "name: anna-cli",
      "description: Headless anna CLI subcommands for scripts, CI, and external CLIs.",
      "---",
      "",
      "Run `anna skill get anna-cli` for the live version-matched reference.",
    ].join("\n"),
    fullGuideMd: [
      `# ANNA Headless CLI Reference (v${daemonVersion})`,
      "",
      "## Commands",
      "- `anna status [--json]` — daemon status, active workers, MCP health",
      "- `anna profile ls [--json]` — list declarative AgentProfiles (zero hidden systemPrompt)",
      "- `anna worker ls [--project <id>] [--json]`",
      "- `anna worker spawn --project <id> --title <title> [--profile <id>] [--json]`",
      "- `anna card ls [--project <id>] [--json]`",
      "- `anna decision ls [--json]` / `anna decision resolve --id <id> --option <opt> [--json]`",
      "- `anna memory search <query> [--json]`",
      "- `anna bus ...` / `anna forge ...` / `anna doctor [--bundle] [--json]`",
      "- `anna skill list [--json]` / `anna skill get <slug> [--stub] [--json]`",
    ].join("\n"),
  };

  return [
    ...BUILTIN_ORCHESTRATION_SKILLS.map((s) => ({
      slug: s.slug,
      name: s.name,
      stubMd: s.stubMd,
      fullGuideMd: `<!-- ANNA v${daemonVersion} live guide -->\n${s.fullGuideMd}`,
    })),
    busGuide,
    cliGuide,
  ];
}

export function resolveLiveSkillGuide(
  slug: string,
  opts?: { stub?: boolean; daemonVersion?: string },
): { slug: string; name: string; daemonVersion: string; stub: boolean; contentMd: string } | null {
  const version = opts?.daemonVersion ?? ANNA_CLI_VERSION;
  const target = slug.trim().toLowerCase();
  const found = listLiveSkillGuides(version).find((g) => g.slug.toLowerCase() === target);
  if (!found) return null;
  const stub = Boolean(opts?.stub);
  return {
    slug: found.slug,
    name: found.name,
    daemonVersion: version,
    stub,
    contentMd: stub ? found.stubMd : found.fullGuideMd,
  };
}

export interface AnnaCliRpcCaller {
  callRpc: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}

export interface AnnaCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const BOOLEAN_FLAGS = new Set([
  "json",
  "help",
  "stub",
  "bundle",
  "draft",
  "include-acked",
  "force",
  "no-start",
]);

function parseFlags(args: string[]): { positionals: string[]; flags: Record<string, string | boolean> } {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const eq = key.indexOf("=");
      if (eq >= 0) {
        flags[key.slice(0, eq)] = key.slice(eq + 1);
      } else if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
      } else {
        const next = args[i + 1];
        if (next && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function readDaemonDiscovery(): { url: string; token: string } {
  if (process.env.ANNA_DAEMON_URL) {
    return {
      url: process.env.ANNA_DAEMON_URL.replace(/\/+$/, ""),
      token: process.env.ANNA_AUTH_TOKEN ?? "",
    };
  }
  const annaHome = process.env.ANNA_HOME || join(homedir(), ".anna");
  const discoveryPath = join(annaHome, "daemon.json");
  if (!existsSync(discoveryPath)) {
    throw new Error(`Daemon discovery file not found at ${discoveryPath}. Is annad running?`);
  }
  const raw = JSON.parse(readFileSync(discoveryPath, "utf8")) as {
    port?: number;
    host?: string;
    token?: string;
    authToken?: string;
  };
  const host = raw.host && raw.host !== "0.0.0.0" ? raw.host : "127.0.0.1";
  const port = raw.port ?? 48219;
  return {
    url: `http://${host}:${port}`,
    // P0-10: daemon.json writes `token` (keep `authToken` fallback for legacy fixtures)
    token: raw.token ?? raw.authToken ?? process.env.ANNA_AUTH_TOKEN ?? "",
  };
}

export function createHttpRpcCaller(): AnnaCliRpcCaller {
  return {
    callRpc: async (method, params = {}) => {
      const { url, token } = readDaemonDiscovery();
      const res = await fetch(`${url}/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method,
          params,
        }),
      });
      const json = (await res.json()) as { result?: unknown; error?: { message?: string } };
      if (!res.ok || json.error) {
        throw new Error(json.error?.message || `RPC ${method} failed (HTTP ${res.status})`);
      }
      return json.result;
    },
  };
}

function formatOut(data: unknown, asJson: boolean): string {
  if (asJson) return `${JSON.stringify(data, null, 2)}\n`;
  if (typeof data === "string") return data.endsWith("\n") ? data : `${data}\n`;
  return `${JSON.stringify(data, null, 2)}\n`;
}

/**
 * Core headless `anna` CLI dispatcher (pure & testable with injectable `caller`).
 */
export async function runAnnaCli(
  argv: string[],
  caller?: AnnaCliRpcCaller,
): Promise<AnnaCliResult> {
  const { positionals, flags } = parseFlags(argv);
  const asJson = Boolean(flags.json);
  const [group, sub, arg3] = positionals;

  if (!group || group === "help" || flags.help) {
    const guide = resolveLiveSkillGuide("anna-cli")!;
    return { exitCode: 0, stdout: formatOut(asJson ? guide : guide.contentMd, asJson), stderr: "" };
  }

  // `anna skill list` / `anna skill get <slug>` work offline directly from current binary!
  if (group === "skill" || group === "skills") {
    if (sub === "list" || sub === "ls" || !sub) {
      const list = listLiveSkillGuides().map((g) => ({ slug: g.slug, name: g.name }));
      return {
        exitCode: 0,
        stdout: formatOut(
          asJson ? { version: ANNA_CLI_VERSION, skills: list } : list.map((s) => `${s.slug}\t${s.name}`).join("\n"),
          asJson,
        ),
        stderr: "",
      };
    }
    if (sub === "get") {
      const slug = arg3 || String(flags.slug ?? "");
      if (!slug) {
        return { exitCode: 2, stdout: "", stderr: "Usage: anna skill get <slug> [--stub] [--json]\n" };
      }
      const guide = resolveLiveSkillGuide(slug, { stub: Boolean(flags.stub) });
      if (!guide) {
        return { exitCode: 1, stdout: "", stderr: `Unknown skill guide: ${slug}\n` };
      }
      return {
        exitCode: 0,
        stdout: formatOut(asJson ? guide : guide.contentMd, asJson),
        stderr: "",
      };
    }
  }

  const rpc = caller ?? createHttpRpcCaller();
  try {
    if (group === "status") {
      const result = await rpc.callRpc("system.status", {});
      return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
    }

    if (group === "profile") {
      if (sub === "ls" || sub === "list" || !sub) {
        const result = await rpc.callRpc("profile.list", { includeBuiltin: true });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
    }

    if (group === "worker") {
      if (sub === "ls" || sub === "list") {
        const result = await rpc.callRpc("subagent.list", {
          ...(typeof flags.project === "string" ? { projectId: flags.project } : {}),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
      if (sub === "spawn") {
        const result = await rpc.callRpc("subagent.spawn", {
          projectId: String(flags.project ?? ""),
          taskTitle: String(flags.title ?? ""),
          ...(typeof flags.profile === "string" ? { profileId: flags.profile } : {}),
          ...(typeof flags.spec === "string" ? { specMd: flags.spec } : {}),
          autoStart: flags["no-start"] ? false : true,
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
    }

    if (group === "card" && (sub === "ls" || sub === "list")) {
      const result = await rpc.callRpc("taskCard.list", {
        ...(typeof flags.project === "string" ? { projectId: flags.project } : {}),
      });
      return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
    }

    if (group === "decision") {
      if (sub === "ls" || sub === "list") {
        const result = await rpc.callRpc("decision.listPending", {});
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
      if (sub === "resolve") {
        const result = await rpc.callRpc("decision.resolve", {
          decisionId: String(flags.id ?? ""),
          optionId: String(flags.option ?? ""),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
    }

    if (group === "memory" && sub === "search") {
      const query = arg3 || String(flags.query ?? "");
      const result = await rpc.callRpc("memory.searchGlobal", { query });
      return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
    }

    if (group === "bus") {
      if (sub === "run-create") {
        const result = await rpc.callRpc("bus.createRun", {
          projectId: String(flags.project ?? ""),
          title: String(flags.title ?? ""),
          ...(typeof flags.mode === "string" ? { mode: flags.mode } : {}),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
      if (sub === "dispatch") {
        const result = await rpc.callRpc("bus.dispatch", {
          runId: String(flags.run ?? ""),
          taskTitle: String(flags.title ?? ""),
          promptMd: String(flags.prompt ?? ""),
          ...(typeof flags.profile === "string" ? { profileId: flags.profile } : {}),
          ...(typeof flags.host === "string" ? { targetHostId: flags.host } : {}),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
      if (sub === "check") {
        const result = await rpc.callRpc("bus.checkDeliveries", {
          ...(typeof flags.run === "string" ? { runId: flags.run } : {}),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
      if (sub === "ack") {
        const result = await rpc.callRpc("bus.ackDelivery", {
          deliveryId: String(flags.delivery ?? ""),
          consumerGeneration: Number(flags.gen ?? 1),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
      if (sub === "ask-resume") {
        const result = await rpc.callRpc("bus.resumeQuestion", {
          messageId: String(flags.message ?? arg3 ?? ""),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
    }

    if (group === "forge") {
      if (sub === "pr-create") {
        const result = await rpc.callRpc("forge.createPr", {
          projectId: String(flags.project ?? ""),
          title: String(flags.title ?? ""),
          body: String(flags.body ?? ""),
          ...(typeof flags.base === "string" ? { baseBranch: flags.base } : {}),
          ...(typeof flags.head === "string" ? { headBranch: flags.head } : {}),
          draft: Boolean(flags.draft),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
      if (sub === "ci") {
        const result = await rpc.callRpc("forge.getCiStatus", {
          projectId: String(flags.project ?? ""),
          ...(flags.pr ? { prNumber: Number(flags.pr) } : {}),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
      if (sub === "checkout") {
        const result = await rpc.callRpc("forge.checkoutPr", {
          projectId: String(flags.project ?? ""),
          prNumber: Number(flags.pr ?? arg3 ?? 0),
        });
        return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
      }
    }

    if (group === "doctor") {
      const result = await rpc.callRpc(flags.bundle ? "diagnostics.exportBundle" : "system.status", {});
      return { exitCode: 0, stdout: formatOut(result, asJson), stderr: "" };
    }

    return { exitCode: 2, stdout: "", stderr: `Unknown command: ${argv.join(" ")}\n` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      exitCode: 1,
      stdout: asJson ? `${JSON.stringify({ ok: false, error: msg })}\n` : "",
      stderr: asJson ? "" : `${msg}\n`,
    };
  }
}

if (import.meta.main) {
  const res = await runAnnaCli(process.argv.slice(2));
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exit(res.exitCode);
}
