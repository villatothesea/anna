import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  ANNA_APP_VERSION,
  ANNA_DAEMON_VERSION,
  DEFAULT_ORCHESTRATION_SETTINGS,
  HUACNLEE_CARGO_REPO_URL,
  RELEASE_AUTO_ARCHIVE_HOURS_DEFAULT,
  releaseAutoArchiveMs,
  type RpcInputParamsMap,
  type RpcMethodName,
  type RpcResultMap,
} from "@anna/shared";
import { ANNA_CLI_VERSION } from "../src/cli/anna-cli.ts";
import { ensureAnnaDirectories, resolveAnnaPaths } from "../src/config/paths.ts";
import { AnnaDaemon } from "../src/daemon.ts";
import { runMigrationsAndSeed, seedDefaultRoleProfilesAndGroups } from "../src/db/schema.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { buildUserAddressingDirective } from "../src/harness/prompt-builder.ts";
import { createTempDir, createTestGitRepo } from "./helpers.ts";

const activeDaemons: AnnaDaemon[] = [];
const tempDirs: string[] = [];

async function callRpc<M extends RpcMethodName>(
  daemon: AnnaDaemon,
  method: M,
  params?: RpcInputParamsMap[M],
): Promise<RpcResultMap[M]> {
  const raw = JSON.stringify({ jsonrpc: "2.0", id: "t128", method, params: params ?? {} });
  const res = await daemon.rpcRouter.dispatchRaw(raw, {
    clientId: "t128-client",
    principal: { role: "local_owner", source: "local_ws" },
  });
  if ("error" in res) {
    throw new Error(`RPC ${method} failed: ${res.error.message}`);
  }
  return res.result as RpcResultMap[M];
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    try {
      await activeDaemons.pop()!.stop();
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
    } catch {
      // ignore transient Win32 handles
    }
  }
});

describe("T128 (C-218): v0.1.00 Fresh-Install Zero-Preset Defaults & Legacy Upgrade Compatibility", () => {
  test("T128.1: Fresh ~/.anna/ boots with zero pre-seeded projects/roles/MCP/remote/plugins, browsable non-auto-downloaded tools, exact v0.1.00 defaults & version", async () => {
    const tempRoot = createTempDir("anna-t128-fresh-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");

    let fastshFetchCalls = 0;
    let cargoFetchCalls = 0;
    const blockedFetch: typeof fetch = (async () => {
      throw new Error("Fresh install MUST NOT auto-download or fetch tools on startup!");
    }) as unknown as typeof fetch;

    const prevRelayEnv = process.env.ANNA_RELAY_URL;
    delete process.env.ANNA_RELAY_URL;

    let daemon1: AnnaDaemon | null = null;
    let daemon2: AnnaDaemon | null = null;

    try {
      daemon1 = new AnnaDaemon({
        annaHome,
        host: "127.0.0.1",
        port: 0,
        startBackgroundTimers: false,
        writeDiscoveryFile: false,
        fastshOptions: {
          platform: "win32",
          arch: "x64",
          env: { LOCALAPPDATA: join(tempRoot, "empty-localappdata"), PATH: "" },
          findInPath: () => null,
          fetchFn: (async (...args: Parameters<typeof fetch>) => {
            fastshFetchCalls += 1;
            return await blockedFetch(...args);
          }) as typeof fetch,
        },
        cargoCacheOptions: {
          platform: "win32",
          arch: "x64",
          env: { USERPROFILE: tempRoot },
          fetchFn: (async (...args: Parameters<typeof fetch>) => {
            cargoFetchCalls += 1;
            return await blockedFetch(...args);
          }) as typeof fetch,
        },
      });
      activeDaemons.push(daemon1);
      const info = daemon1.start();

      // 1. Formal version 0.1.00 reported consistently across shared constants, daemon, HTTP /health, hello, status, CLI & MCP
      expect(ANNA_APP_VERSION).toBe("0.1.01");
      expect(ANNA_DAEMON_VERSION).toBe("0.1.01");
      expect(ANNA_CLI_VERSION).toBe("0.1.01");
      expect(daemon1.version).toBe("0.1.01");
      expect(info.version).toBe("0.1.01");

      const healthRes = await fetch(`${info.httpUrl}/health`, {
        headers: { Authorization: `Bearer ${info.token}` },
      });
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as { version: string };
      expect(healthBody.version).toBe("0.1.01");

      const statusRes = await callRpc(daemon1, "system.status", {});
      expect(statusRes.version).toBe("0.1.01");

      const hello = await callRpc(daemon1, "system.hello", {
        clientName: "t128-desktop",
        clientVersion: "0.1.01",
        lastSeqId: 0,
      });
      expect(hello.daemonVersion).toBe("0.1.01");
      expect(hello.syncMode).toBe("full_snapshot");

      // MCP initialize serverInfo version is also 0.1.00
      const mcpSession = daemon1.mcpGateway.issueSessionToken({
        roleScope: "anna",
      });
      const mcpInitRes = await fetch(`${info.httpUrl}/mcp?st=${mcpSession.token}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${mcpSession.token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "t128", version: "0.1.01" },
          },
        }),
      });
      expect(mcpInitRes.status).toBe(200);
      const mcpInitBody = (await mcpInitRes.json()) as {
        result?: { serverInfo?: { version?: string } };
      };
      expect(mcpInitBody.result?.serverInfo?.version).toBe("0.1.01");

      // 2. Zero pre-seeded business data: 0 projects, 0 roles, 0 roleGroups, 0 agentProfiles,
      //    0 MCPs, 0 remote peers/devices, 0 plugins, 0 calendar/bookmarks/deliverables/taskCards/releases/hooks/schedules
      const snap = hello.snapshot!;
      expect(snap.projects).toEqual([]);
      expect(snap.botGroups).toEqual([]);
      expect(snap.roleProfiles).toEqual([]);
      expect(snap.roleGroups).toEqual([]);
      expect(snap.calendarEvents).toEqual([]);
      expect(snap.deliverables).toEqual([]);
      expect(snap.taskCards).toEqual([]);
      expect(snap.releases).toEqual([]);
      expect(snap.hooks).toEqual([]);
      expect(snap.schedules).toEqual([]);
      expect(snap.pendingDecisions).toEqual([]);

      const roleList = await callRpc(daemon1, "roleProfile.list", {});
      expect(roleList.profiles).toEqual([]);
      expect(roleList.groups).toEqual([]);

      const profileList = await callRpc(daemon1, "profile.list", {});
      expect(profileList.profiles).toEqual([]);
      expect(daemon1.repos.agentProfiles.listProfiles(true)).toEqual([]);

      expect(daemon1.repos.bookmarks.list()).toEqual([]);

      const mcpList = await callRpc(daemon1, "mcp.list", {});
      expect(mcpList.servers).toEqual([]);

      const remoteCfg = await callRpc(daemon1, "remote.getConfig", {});
      expect(daemon1.remoteStore.get().pairedDevices).toEqual([]);
      expect(remoteCfg.config.relayEnabled).toBe(false);
      expect(remoteCfg.config.relayUrl).toBe("");
      const peersRes = await callRpc(daemon1, "remote.listPeers", {});
      expect(peersRes.peers).toEqual([]);

      const pluginsRes = await callRpc(daemon1, "plugin.package.list", {});
      expect(pluginsRes.plugins).toEqual([]);
      expect(daemon1.pluginV2Runtime.listActiveTools()).toEqual([]);

      const customToolsRes = await callRpc(daemon1, "tools.listCustom", {});
      expect(customToolsRes.tools).toEqual([]);

      // 3. Tools: FastSH & huacnlee/cargo remain browsable recommended entries, NEVER auto-downloaded/enabled
      const fastshStatus = await callRpc(daemon1, "fastsh.getStatus", { checkUpdate: false });
      expect(fastshStatus.supported).toBe(true);
      expect(fastshStatus.enabled).toBe(false);
      expect(fastshStatus.installed).toBe(false);
      expect(fastshStatus.installing).toBe(false);
      expect(fastshFetchCalls).toBe(0);

      const cargoStatus = await callRpc(daemon1, "tools.cargo.getStatus", { checkUpdate: false });
      expect(cargoStatus.supported).toBe(true);
      expect(cargoStatus.repoUrl).toBe(HUACNLEE_CARGO_REPO_URL);
      expect(cargoStatus.enabled).toBe(false);
      expect(cargoStatus.installed).toBe(false);
      expect(cargoStatus.installing).toBe(false);
      expect(cargoFetchCalls).toBe(0);

      // 4. Orchestration & Security defaults (strictly aligned with user-confirmed screenshot)
      const settingsRes = await callRpc(daemon1, "settings.get", {});
      const s = settingsRes.settings;
      expect(DEFAULT_ORCHESTRATION_SETTINGS).toEqual({
        modelConcurrencyLimits: {},
        releaseMode: "batch_on_release",
        mergePolicy: "on_demand",
        headlessUiTestRedline: true,
        roleFallbackTimeoutMinutes: 5,
      });
      expect(s.orchestrationSettings).toEqual({
        modelConcurrencyLimits: {},
        releaseMode: "batch_on_release",
        mergePolicy: "on_demand",
        headlessUiTestRedline: true,
        roleFallbackTimeoutMinutes: 5,
      });
      expect(RELEASE_AUTO_ARCHIVE_HOURS_DEFAULT).toBe(1);
      expect(s.releaseAutoArchiveHours).toBe(1);
      expect(releaseAutoArchiveMs(s.releaseAutoArchiveHours)).toBe(3_600_000);
      expect(s.allowPrivateEndpointProbe).toBe(false);
      expect(s.strictMemoryInjectionGuard).toBe(true);
      expect(s.allowProxyEnvInAnnaYaml).toBe(false);

      // 5. Workspace backend defaults
      expect(s.userName).toBeUndefined();
      expect(daemon1.repos.settings.getUserName()).toBeUndefined();
      const addrDirective = buildUserAddressingDirective(s.userName);
      expect(addrDirective).not.toContain("VILLA");
      expect(addrDirective).toContain("中性的「你」");

      expect(s.permissionMode).toBe("bypass");
      expect(s.annaBotSettings.permissionMode).toBe("bypass");
      expect(s.preferredIde).toBe("vscode");
      expect(s.copyUntrackedFiles).toEqual([".env", ".env.local", ".dev.vars"]);
      expect(s.defaultBusySendMode).toBe("steer");

      // 6. Updating an unrelated setting + restarting daemon MUST NOT resurrect roles/groups!
      await callRpc(daemon1, "settings.update", { preferredIde: "cursor" });
      await daemon1.stop();
      activeDaemons.pop();
      daemon1 = null;

      daemon2 = new AnnaDaemon({
        annaHome,
        host: "127.0.0.1",
        port: 0,
        startBackgroundTimers: false,
        writeDiscoveryFile: false,
      });
      activeDaemons.push(daemon2);
      daemon2.start();

      expect(daemon2.repos.projects.list(true)).toEqual([]);
      expect(daemon2.repos.roleProfiles.list()).toEqual([]);
      expect(daemon2.repos.roleProfiles.listGroups()).toEqual([]);
      expect(daemon2.repos.agentProfiles.listProfiles(true)).toEqual([]);
      expect(daemon2.repos.settings.getFullSettings().preferredIde).toBe("cursor");
      expect(daemon2.repos.settings.getFullSettings().defaultBusySendMode).toBe("steer");
    } finally {
      if (prevRelayEnv !== undefined) {
        process.env.ANNA_RELAY_URL = prevRelayEnv;
      }
    }
  }, 30_000);

  test("T128.2: Upgrading an existing legacy user DB strictly preserves existing projects, roles, role groups, userName, busySendMode & security toggles", async () => {
    const tempRoot = createTempDir("anna-t128-legacy-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");
    const paths = resolveAnnaPaths(annaHome);
    ensureAnnaDirectories(paths);
    const dbPath = paths.dbPath;
    const repoDir = await createTestGitRepo(tempRoot, "LegacyUserProj");

    // 1. Construct a legacy user DB with pre-existing roles, project, and customized settings
    const sqlite = new AnnaSqlite(dbPath);
    const repos = createRepositories(sqlite);
    seedDefaultRoleProfilesAndGroups(sqlite.db);
    const customRole = repos.roleProfiles.create({
      code: "QA-CUSTOM",
      name: "定制测试",
      description: "老用户自定义角色",
      isolationMode: "worktree",
      primaryModel: { cli: "codex", modelId: "gpt-5.4", thinking: "high" },
    });
    const legacyProj = repos.projects.create({
      name: "LegacyUserProj",
      slug: "legacy-user-proj",
      rootPath: repoDir,
      defaultBranch: "main",
      integrationBranch: "main",
      logoPath: null,
      orchestratorCli: "claude",
      color: "#88C0D0",
    });
    repos.settings.updateFullSettings({
      userName: "Alex",
      defaultBusySendMode: "queue",
      preferredIde: "cursor",
      allowPrivateEndpointProbe: true,
      allowProxyEnvInAnnaYaml: true,
      strictMemoryInjectionGuard: false,
      releaseAutoArchiveHours: 6,
      orchestrationSettings: {
        releaseMode: "auto_on_merge",
        mergePolicy: "auto_small_fix",
        headlessUiTestRedline: false,
        roleFallbackTimeoutMinutes: 10,
        modelConcurrencyLimits: { "claude-opus-5-5": 2 },
      },
    });
    // Simulate re-running migrations on upgrade
    runMigrationsAndSeed(sqlite.db);
    sqlite.close();

    // 2. Boot daemon on the legacy DB -> ZERO data loss, ZERO default overwrite!
    const daemon = new AnnaDaemon({
      annaHome,
      host: "127.0.0.1",
      port: 0,
      startBackgroundTimers: false,
      writeDiscoveryFile: false,
    });
    activeDaemons.push(daemon);
    daemon.start();

    expect(daemon.repos.projects.list(true).map((p) => p.id)).toEqual([legacyProj.id]);
    const roles = daemon.repos.roleProfiles.list();
    expect(roles.some((r) => r.id === "role_worker")).toBe(true);
    expect(roles.some((r) => r.id === customRole.id && r.code === "QA-CUSTOM")).toBe(true);
    expect(daemon.repos.roleProfiles.listGroups().length).toBeGreaterThanOrEqual(2);

    const s = daemon.repos.settings.getFullSettings();
    expect(s.userName).toBe("Alex");
    expect(s.defaultBusySendMode).toBe("queue");
    expect(s.preferredIde).toBe("cursor");
    expect(s.allowPrivateEndpointProbe).toBe(true);
    expect(s.allowProxyEnvInAnnaYaml).toBe(true);
    expect(s.strictMemoryInjectionGuard).toBe(false);
    expect(s.releaseAutoArchiveHours).toBe(6);
    expect(s.orchestrationSettings).toEqual({
      releaseMode: "auto_on_merge",
      mergePolicy: "auto_small_fix",
      headlessUiTestRedline: false,
      roleFallbackTimeoutMinutes: 10,
      modelConcurrencyLimits: { "claude-opus-5-5": 2 },
    });
  }, 30_000);
});
