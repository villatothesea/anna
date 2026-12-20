import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { CliDriverId } from "@anna/shared";
import type { AnnaPaths } from "../config/paths.ts";
import type { ExtraMcpServerConfig } from "../harness/driver.interface.ts";
import { RESERVED_ANNA_MCP_SERVER_NAMES } from "./server-names.ts";

export interface InjectedMcpConfig {
  mcpUrl: string;
  configFilePath?: string;
  extraCliArgs: string[];
  cleanup: () => void;
}

const STDIO_BRIDGE_PATH = resolve(dirname(Bun.main), "mcp", "stdio-bridge.ts");

function isRemoteMcpServer(
  srv: ExtraMcpServerConfig,
): srv is Extract<ExtraMcpServerConfig, { transport: "http" | "sse" }> {
  return srv.transport === "http" || srv.transport === "sse";
}

function sanitizeExtraMcpServers(
  extraMcpServers: ExtraMcpServerConfig[] | undefined,
): ExtraMcpServerConfig[] {
  const out: ExtraMcpServerConfig[] = [];
  const seen = new Set<string>(RESERVED_ANNA_MCP_SERVER_NAMES);
  for (const srv of extraMcpServers ?? []) {
    const key = srv.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(srv);
  }
  return out;
}

function formatTomlKeySegment(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

/**
 * Generates zero-pollution per-session MCP configuration for any supported local CLI.
 */
export function prepareMcpConfigForCli(input: {
  cli: CliDriverId;
  httpUrl: string;
  sessionToken: string;
  paths: AnnaPaths;
  extraMcpServers?: ExtraMcpServerConfig[];
}): InjectedMcpConfig {
  const mcpUrl = `${input.httpUrl}/mcp?st=${encodeURIComponent(input.sessionToken)}`;
  const extraServers = sanitizeExtraMcpServers(input.extraMcpServers);
  mkdirSync(input.paths.mcpConfigsDir, { recursive: true });

  if (input.cli === "claude") {
    const configFilePath = join(
      input.paths.mcpConfigsDir,
      `claude-${input.sessionToken.slice(0, 12)}.mcp.json`,
    );
    const mcpServers: Record<string, unknown> = {
      anna: {
        type: "http",
        url: mcpUrl,
      },
    };
    for (const srv of extraServers) {
      if (isRemoteMcpServer(srv)) {
        mcpServers[srv.name] = {
          type: srv.transport,
          url: srv.url,
          ...(srv.headers && Object.keys(srv.headers).length > 0
            ? { headers: { ...srv.headers } }
            : {}),
        };
      } else {
        mcpServers[srv.name] = {
          type: "stdio",
          command: srv.command,
          args: [...srv.args],
          ...(srv.env && Object.keys(srv.env).length > 0 ? { env: { ...srv.env } } : {}),
        };
      }
    }
    const payload = { mcpServers };
    writeFileSync(configFilePath, JSON.stringify(payload, null, 2), "utf8");
    return {
      mcpUrl,
      configFilePath,
      extraCliArgs: ["--mcp-config", configFilePath],
      cleanup: () => {
        try {
          rmSync(configFilePath, { force: true });
        } catch {
          // ignore
        }
      },
    };
  }

  if (input.cli === "codex") {
    const extraCliArgs: string[] = ["-c", `mcp_servers.anna.url="${mcpUrl}"`];
    for (const srv of extraServers) {
      const serverKey = formatTomlKeySegment(srv.name);
      if (isRemoteMcpServer(srv)) {
        extraCliArgs.push("-c", `mcp_servers.${serverKey}.url=${JSON.stringify(srv.url)}`);
        for (const [k, v] of Object.entries(srv.headers ?? {})) {
          extraCliArgs.push(
            "-c",
            `mcp_servers.${serverKey}.http_headers.${formatTomlKeySegment(k)}=${JSON.stringify(v)}`,
          );
        }
      } else {
        extraCliArgs.push("-c", `mcp_servers.${serverKey}.command=${JSON.stringify(srv.command)}`);
        extraCliArgs.push("-c", `mcp_servers.${serverKey}.args=${JSON.stringify(srv.args)}`);
        for (const [k, v] of Object.entries(srv.env ?? {})) {
          extraCliArgs.push(
            "-c",
            `mcp_servers.${serverKey}.env.${formatTomlKeySegment(k)}=${JSON.stringify(v)}`,
          );
        }
      }
    }
    return {
      mcpUrl,
      extraCliArgs,
      cleanup: () => {},
    };
  }

  if (input.cli === "opencode") {
    const configFilePath = join(
      input.paths.mcpConfigsDir,
      `opencode-${input.sessionToken.slice(0, 12)}.json`,
    );
    const mcp: Record<string, unknown> = {
      anna: {
        type: "remote",
        url: mcpUrl,
        enabled: true,
      },
    };
    for (const srv of extraServers) {
      if (isRemoteMcpServer(srv)) {
        mcp[srv.name] = {
          type: "remote",
          url: srv.url,
          ...(srv.headers && Object.keys(srv.headers).length > 0
            ? { headers: { ...srv.headers } }
            : {}),
          enabled: true,
        };
      } else {
        mcp[srv.name] = {
          type: "local",
          command: [srv.command, ...srv.args],
          ...(srv.env && Object.keys(srv.env).length > 0
            ? { environment: { ...srv.env } }
            : {}),
          enabled: true,
        };
      }
    }
    const payload = { mcp };
    writeFileSync(configFilePath, JSON.stringify(payload, null, 2), "utf8");
    return {
      mcpUrl,
      configFilePath,
      extraCliArgs: [],
      cleanup: () => {
        try {
          rmSync(configFilePath, { force: true });
        } catch {
          // ignore
        }
      },
    };
  }

  // antigravity / generic stdio fallback
  const configFilePath = join(
    input.paths.mcpConfigsDir,
    `agy-${input.sessionToken.slice(0, 12)}.mcp.json`,
  );
  const mcpServers: Record<string, unknown> = {
    anna: {
      command: "bun",
      args: ["run", STDIO_BRIDGE_PATH, "--url", mcpUrl],
    },
  };
  for (const srv of extraServers) {
    if (isRemoteMcpServer(srv)) {
      mcpServers[srv.name] = {
        type: srv.transport,
        url: srv.url,
        ...(srv.headers && Object.keys(srv.headers).length > 0
          ? { headers: { ...srv.headers } }
          : {}),
      };
    } else {
      mcpServers[srv.name] = {
        command: srv.command,
        args: [...srv.args],
        ...(srv.env && Object.keys(srv.env).length > 0 ? { env: { ...srv.env } } : {}),
      };
    }
  }
  const payload = { mcpServers };
  writeFileSync(configFilePath, JSON.stringify(payload, null, 2), "utf8");
  return {
    mcpUrl,
    configFilePath,
    extraCliArgs: [],
    cleanup: () => {
      try {
        rmSync(configFilePath, { force: true });
      } catch {
        // ignore
      }
    },
  };
}
