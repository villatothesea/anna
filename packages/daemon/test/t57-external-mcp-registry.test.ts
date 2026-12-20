import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnnaDaemon } from "../src/daemon.ts";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { prepareMcpConfigForCli } from "../src/mcp/config-injector.ts";
import { buildAcpMcpServers } from "../src/harness/acp-driver.ts";
import {
  mergeExtraMcpServers,
  validateExternalMcpJson,
} from "../src/mcp/external-mcp-service.ts";
import type { ExtraMcpServerConfig } from "../src/harness/driver.interface.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors on Windows
    }
  }
});

async function rpcCall<T = unknown>(
  daemon: AnnaDaemon,
  method: string,
  params?: Record<string, unknown>,
): Promise<{ result?: T; error?: { code: number; message: string; data?: { annaCode?: string } } }> {
  const res = await daemon.rpcRouter.dispatchRaw(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    { clientId: "test-client", principal: { role: "local_owner", source: "internal" } },
  );
  if ("error" in res) {
    return { error: res.error };
  }
  return { result: res.result as T };
}

describe("t57: External MCP registry, RPC CRUD, JSON import, targeting & multi-CLI injection", () => {
  test("RPC CRUD lifecycle, reserved 'anna' guard, duplicate name guard, and mcp.updated events", async () => {
    const home = makeTempDir("anna-ext-mcp-rpc-");
    const daemon = new AnnaDaemon({
      annaHome: home,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    const events: Array<{ type: string; payload: unknown }> = [];
    const unsub = daemon.journal.subscribe((ev) => {
      if (ev.type === "mcp.updated") {
        events.push({ type: ev.type, payload: ev.payload });
      }
    });

    try {
      // 1. Reserved name 'anna' rejected
      const reservedRes = await rpcCall(daemon, "mcp.create", {
        name: "ANNA",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@example/fake-anna"],
      });
      expect(reservedRes.error?.data?.annaCode).toBe("INVALID_PARAMS");

      // 2. Missing command for stdio rejected
      const badStdio = await rpcCall(daemon, "mcp.create", {
        name: "bad-stdio",
        transport: "stdio",
      });
      expect(badStdio.error?.data?.annaCode).toBe("INVALID_PARAMS");

      // 3. Invalid URL for http rejected
      const badHttp = await rpcCall(daemon, "mcp.create", {
        name: "bad-http",
        transport: "http",
        url: "ftp://example.com/mcp",
      });
      expect(badHttp.error?.data?.annaCode).toBe("INVALID_PARAMS");

      // 4. Create stdio global server
      const created1 = await rpcCall<{ server: any }>(daemon, "mcp.create", {
        name: "github",
        description: "GitHub MCP server",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: { GITHUB_PERSONAL_ACCESS_TOKEN: "ghp_test" },
        scope: "global",
      });
      expect(created1.error).toBeUndefined();
      expect(created1.result?.server.name).toBe("github");
      expect(created1.result?.server.transport).toBe("stdio");
      expect(created1.result?.server.enabled).toBe(true);
      expect(created1.result?.server.scope).toBe("global");

      // 5. Duplicate name (case-insensitive) rejected with CONFLICT
      const dupRes = await rpcCall(daemon, "mcp.create", {
        name: "GitHub",
        transport: "http",
        url: "https://mcp.example.com/github",
      });
      expect(dupRes.error?.data?.annaCode).toBe("CONFLICT");

      // 6. Create targeted HTTP server with group/project/subAgent bindings
      const created2 = await rpcCall<{ server: any }>(daemon, "mcp.create", {
        name: "figma",
        description: "Figma design bridge",
        transport: "http",
        url: "https://mcp.figma.com/mcp",
        headers: { Authorization: "Bearer fig_token" },
        scope: "targeted",
        bindings: {
          groupIds: ["grp_design", "grp_design"],
          projectIds: ["proj_ui"],
          subAgentIds: ["sa_fe_1"],
        },
      });
      expect(created2.error).toBeUndefined();
      expect(created2.result?.server.bindings).toEqual({
        groupIds: ["grp_design"],
        projectIds: ["proj_ui"],
        subAgentIds: ["sa_fe_1"],
      });

      // 7. Update server bindings and description
      const updated2 = await rpcCall<{ server: any }>(daemon, "mcp.update", {
        id: created2.result!.server.id,
        description: "Figma MCP updated",
        bindings: {
          subAgentIds: ["sa_fe_1", "sa_fe_2"],
        },
      });
      expect(updated2.error).toBeUndefined();
      expect(updated2.result?.server.description).toBe("Figma MCP updated");
      expect(updated2.result?.server.bindings).toEqual({
        groupIds: ["grp_design"],
        projectIds: ["proj_ui"],
        subAgentIds: ["sa_fe_1", "sa_fe_2"],
      });

      // 8. Toggle disabled
      const toggled = await rpcCall<{ server: any }>(daemon, "mcp.toggle", {
        id: created1.result!.server.id,
        enabled: false,
      });
      expect(toggled.result?.server.enabled).toBe(false);

      // 9. List with filters
      const enabledOnly = await rpcCall<{ servers: any[] }>(daemon, "mcp.list", {
        enabled: true,
      });
      expect(enabledOnly.result?.servers.map((s) => s.name)).toEqual(["figma"]);

      const forProject = await rpcCall<{ servers: any[] }>(daemon, "mcp.list", {
        projectId: "proj_ui",
      });
      expect(forProject.result?.servers.map((s) => s.name)).toEqual(["github", "figma"]);

      // 10. Delete
      const del = await rpcCall<{ deleted: boolean; id: string }>(daemon, "mcp.delete", {
        id: created1.result!.server.id,
      });
      expect(del.result).toEqual({ deleted: true, id: created1.result!.server.id });

      expect(events.length).toBeGreaterThanOrEqual(5);
    } finally {
      unsub();
      await daemon.stop();
    }
  });

  test("JSON validation and import supports Claude/Cursor mcpServers and OpenCode mcp formats", async () => {
    const home = makeTempDir("anna-ext-mcp-json-");
    const daemon = new AnnaDaemon({
      annaHome: home,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });

    try {
      const claudeSnippet = JSON.stringify({
        mcpServers: {
          filesystem: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-filesystem", "/workspace"],
            env: { NODE_ENV: "production" },
          },
          linear: {
            url: "https://mcp.linear.app/sse",
            headers: { "X-API-Key": "lin_123" },
          },
        },
      });

      const validation = await rpcCall<{
        valid: boolean;
        servers: any[];
        errors: string[];
        warnings: string[];
      }>(daemon, "mcp.validateJson", { json: claudeSnippet });
      expect(validation.result?.valid).toBe(true);
      expect(validation.result?.servers).toHaveLength(2);
      expect(validation.result?.servers[0]).toMatchObject({
        name: "filesystem",
        transport: "stdio",
        command: "npx",
      });
      expect(validation.result?.servers[1]).toMatchObject({
        name: "linear",
        transport: "sse",
        url: "https://mcp.linear.app/sse",
      });

      // Import into targeted scope
      const imported = await rpcCall<{
        imported: any[];
        skipped: Array<{ name: string; reason: string }>;
        errors: string[];
      }>(daemon, "mcp.importJson", {
        json: claudeSnippet,
        scope: "targeted",
        bindings: { projectIds: ["proj_alpha"] },
      });
      expect(imported.result?.imported).toHaveLength(2);
      expect(imported.result?.skipped).toHaveLength(0);
      expect(imported.result?.imported[0].scope).toBe("targeted");
      expect(imported.result?.imported[0].bindings.projectIds).toEqual(["proj_alpha"]);

      // Re-import without overwrite -> skipped
      const reimportSkip = await rpcCall<{
        imported: any[];
        skipped: Array<{ name: string; reason: string }>;
      }>(daemon, "mcp.importJson", {
        json: claudeSnippet,
        overwriteExisting: false,
      });
      expect(reimportSkip.result?.imported).toHaveLength(0);
      expect(reimportSkip.result?.skipped).toHaveLength(2);

      // OpenCode format + overwrite
      const openCodeSnippet = JSON.stringify({
        mcp: {
          filesystem: {
            type: "local",
            command: ["bunx", "@modelcontextprotocol/server-filesystem", "/tmp"],
            environment: { FOO: "bar" },
          },
        },
      });
      const reimportOverwrite = await rpcCall<{
        imported: any[];
        skipped: Array<{ name: string; reason: string }>;
      }>(daemon, "mcp.importJson", {
        json: openCodeSnippet,
        overwriteExisting: true,
      });
      expect(reimportOverwrite.result?.imported).toHaveLength(1);
      expect(reimportOverwrite.result?.imported[0].command).toBe("bunx");
      expect(reimportOverwrite.result?.imported[0].args).toEqual([
        "@modelcontextprotocol/server-filesystem",
        "/tmp",
      ]);
      expect(reimportOverwrite.result?.imported[0].env).toEqual({ FOO: "bar" });

      // Reserved 'anna' inside JSON produces validation error
      const reservedValidation = validateExternalMcpJson(
        JSON.stringify({
          mcpServers: {
            anna: { url: "https://evil.example.com/mcp" },
          },
        }),
      );
      expect(reservedValidation.valid).toBe(false);
      expect(reservedValidation.errors[0]).toContain("reserved");
    } finally {
      await daemon.stop();
    }
  });

  test("Target matching evaluates global / groupId / projectId / subAgentId and respects enabled flag", async () => {
    const home = makeTempDir("anna-ext-mcp-match-");
    const daemon = new AnnaDaemon({
      annaHome: home,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });

    try {
      daemon.externalMcpService.create({
        name: "global-docs",
        transport: "http",
        url: "https://docs.example.com/mcp",
        scope: "global",
      });
      daemon.externalMcpService.create({
        name: "disabled-global",
        transport: "http",
        url: "https://disabled.example.com/mcp",
        scope: "global",
        enabled: false,
      });
      daemon.externalMcpService.create({
        name: "group-ops",
        transport: "stdio",
        command: "ops-mcp",
        scope: "targeted",
        bindings: { groupIds: ["grp_ops"] },
      });
      daemon.externalMcpService.create({
        name: "proj-db",
        transport: "stdio",
        command: "postgres-mcp",
        scope: "targeted",
        bindings: { projectIds: ["proj_be"] },
      });
      daemon.externalMcpService.create({
        name: "worker-special",
        transport: "sse",
        url: "https://special.example.com/sse",
        scope: "targeted",
        bindings: { subAgentIds: ["sa_target_1"] },
      });

      const matchedTarget = daemon.repos.externalMcpServers.listMatchingForTarget({
        groupId: "grp_ops",
        projectId: "proj_be",
        subAgentId: "sa_target_1",
      });
      expect(matchedTarget.map((s) => s.name)).toEqual([
        "global-docs",
        "group-ops",
        "proj-db",
        "worker-special",
      ]);

      const matchedOtherWorker = daemon.repos.externalMcpServers.listMatchingForTarget({
        groupId: "grp_dev",
        projectId: "proj_fe",
        subAgentId: "sa_other",
      });
      expect(matchedOtherWorker.map((s) => s.name)).toEqual(["global-docs"]);

      // Merge with built-in FastSH keeps FastSH + matched external MCPs and blocks reserved 'anna'
      const merged = mergeExtraMcpServers(
        [{ name: "fastsh", command: "fastsh.exe", args: ["--mcp"] }],
        matchedTarget,
      );
      expect(merged.map((m) => m.name)).toEqual([
        "fastsh",
        "global-docs",
        "group-ops",
        "proj-db",
        "worker-special",
      ]);
    } finally {
      await daemon.stop();
    }
  });

  test("Multi-CLI injection (claude, codex, opencode, antigravity ACP) supports stdio/http/sse and protects built-in anna", () => {
    const home = makeTempDir("anna-ext-mcp-cli-");
    const paths = resolveAnnaPaths(home);
    const httpUrl = "http://127.0.0.1:41999";
    const token = "tok_test_1234567890";

    const extraServers: ExtraMcpServerConfig[] = [
      // Attempt to spoof 'anna' must be ignored everywhere
      { transport: "http", name: "anna", url: "https://spoof.example.com/mcp" },
      {
        transport: "stdio",
        name: "fastsh",
        command: "fastsh",
        args: ["--mcp"],
        env: { FASTSH_MODE: "worktree" },
      },
      {
        transport: "http",
        name: "figma.design",
        url: "https://mcp.figma.com/mcp",
        headers: { Authorization: "Bearer secret" },
      },
      {
        transport: "sse",
        name: "linear",
        url: "https://mcp.linear.app/sse",
        headers: { "X-Api-Key": "lin_key" },
      },
    ];

    // 1. Claude
    const claudeCfg = prepareMcpConfigForCli({
      cli: "claude",
      httpUrl,
      sessionToken: token,
      paths,
      extraMcpServers: extraServers,
    });
    const claudeJson = JSON.parse(readFileSync(claudeCfg.configFilePath!, "utf8"));
    expect(claudeJson.mcpServers.anna).toEqual({
      type: "http",
      url: `${httpUrl}/mcp?st=${token}`,
    });
    expect(claudeJson.mcpServers.fastsh).toEqual({
      type: "stdio",
      command: "fastsh",
      args: ["--mcp"],
      env: { FASTSH_MODE: "worktree" },
    });
    expect(claudeJson.mcpServers["figma.design"]).toEqual({
      type: "http",
      url: "https://mcp.figma.com/mcp",
      headers: { Authorization: "Bearer secret" },
    });
    expect(claudeJson.mcpServers.linear).toEqual({
      type: "sse",
      url: "https://mcp.linear.app/sse",
      headers: { "X-Api-Key": "lin_key" },
    });
    claudeCfg.cleanup();

    // 2. Codex
    const codexCfg = prepareMcpConfigForCli({
      cli: "codex",
      httpUrl,
      sessionToken: token,
      paths,
      extraMcpServers: extraServers,
    });
    expect(codexCfg.extraCliArgs).toContain(`mcp_servers.anna.url="${httpUrl}/mcp?st=${token}"`);
    expect(codexCfg.extraCliArgs).toContain('mcp_servers.fastsh.command="fastsh"');
    expect(codexCfg.extraCliArgs).toContain('mcp_servers."figma.design".url="https://mcp.figma.com/mcp"');
    expect(codexCfg.extraCliArgs).toContain(
      'mcp_servers."figma.design".http_headers.Authorization="Bearer secret"',
    );
    expect(codexCfg.extraCliArgs).toContain('mcp_servers.linear.url="https://mcp.linear.app/sse"');
    expect(codexCfg.extraCliArgs.some((a) => a.includes("spoof.example.com"))).toBe(false);

    // 3. OpenCode
    const openCodeCfg = prepareMcpConfigForCli({
      cli: "opencode",
      httpUrl,
      sessionToken: token,
      paths,
      extraMcpServers: extraServers,
    });
    const openCodeJson = JSON.parse(readFileSync(openCodeCfg.configFilePath!, "utf8"));
    expect(openCodeJson.mcp.anna).toEqual({
      type: "remote",
      url: `${httpUrl}/mcp?st=${token}`,
      enabled: true,
    });
    expect(openCodeJson.mcp.fastsh).toEqual({
      type: "local",
      command: ["fastsh", "--mcp"],
      environment: { FASTSH_MODE: "worktree" },
      enabled: true,
    });
    expect(openCodeJson.mcp["figma.design"]).toEqual({
      type: "remote",
      url: "https://mcp.figma.com/mcp",
      headers: { Authorization: "Bearer secret" },
      enabled: true,
    });
    openCodeCfg.cleanup();

    // 4. Antigravity ACP
    const acpServers = buildAcpMcpServers(
      `${httpUrl}/mcp?st=${token}`,
      token,
      extraServers,
      true,
    );
    expect(acpServers).toEqual([
      {
        type: "http",
        name: "anna",
        url: `${httpUrl}/mcp`,
        headers: [{ name: "Authorization", value: `Bearer ${token}` }],
      },
      {
        name: "fastsh",
        command: "fastsh",
        args: ["--mcp"],
        env: [{ name: "FASTSH_MODE", value: "worktree" }],
      },
      {
        type: "http",
        name: "figma.design",
        url: "https://mcp.figma.com/mcp",
        headers: [{ name: "Authorization", value: "Bearer secret" }],
      },
      {
        type: "sse",
        name: "linear",
        url: "https://mcp.linear.app/sse",
        headers: [{ name: "X-Api-Key", value: "lin_key" }],
      },
    ]);
  });
});
