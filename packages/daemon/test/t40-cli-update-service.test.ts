import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLI_DRIVER_IDS,
  type AnnaServerEvent,
  type CliDriverId,
  type CliSupplyItemDTO,
  type CliUpdateInfoDTO,
  type RpcResultMap,
} from "@anna/shared";
import {
  CliUpdateService,
  compareSemver,
  defaultFetchLatestVersion,
  defaultRunUpdateCommand,
  extractSemver,
  isVersionNewer,
  resolveCliUpdateCommand,
  type CliUpdateCommandRequest,
} from "../src/cli-supply/cli-update-service.ts";
import {
  buildWindowsBatchSpawnArgv,
  resolveWindowsCliExecutable,
} from "../src/cli-supply/registry.ts";
import { AnnaDaemon } from "../src/daemon.ts";
import { ContractFixtureCliDriver } from "../src/harness/driver-factory.ts";
import type { EventJournal } from "../src/db/event-journal.ts";

function makeSupply(
  id: CliDriverId,
  version: string | null,
  executablePath: string | null = `/usr/local/bin/${id}`,
): CliSupplyItemDTO {
  return {
    id,
    displayName: id,
    tier: id === "claude" || id === "antigravity" ? "primary" : "optional",
    installed: Boolean(executablePath),
    ready: Boolean(executablePath && version),
    executablePath,
    version,
    preferredTransport: "stream_json",
    supportsAcp: id === "antigravity" || id === "opencode",
    supportsStreamJson: true,
    supportsNativeFork: id !== "antigravity",
    defaultModelId: null,
    models: [],
  };
}

function makeFakeRegistry(initial: CliSupplyItemDTO[]) {
  let items = initial.map((x) => ({ ...x }));
  let listCalls = 0;
  let forceListCalls = 0;
  return {
    setVersion(cli: CliDriverId, version: string | null) {
      items = items.map((item) => (item.id === cli ? { ...item, version } : item));
    },
    getStats: () => ({ listCalls, forceListCalls }),
    async list(forceRefresh = false): Promise<CliSupplyItemDTO[]> {
      listCalls++;
      if (forceRefresh) forceListCalls++;
      return items.map((x) => ({ ...x }));
    },
    async getDriver(id: CliDriverId, forceRefresh = false): Promise<CliSupplyItemDTO | null> {
      const all = await this.list(forceRefresh);
      return all.find((d) => d.id === id) ?? null;
    },
  };
}

function makeFakeJournal() {
  const events: Array<{ type: string; payload: { updates: CliUpdateInfoDTO[] } }> = [];
  const journal = {
    emitTransient(input: { type: string; payload: unknown }) {
      events.push(input as { type: string; payload: { updates: CliUpdateInfoDTO[] } });
      return {
        seqId: 0,
        transient: true,
        ts: Date.now(),
        type: input.type,
        payload: input.payload,
      } as unknown as AnnaServerEvent;
    },
  } as unknown as Pick<EventJournal, "emitTransient">;
  return { journal, events };
}

async function rpcCall<M extends keyof RpcResultMap>(
  daemon: AnnaDaemon,
  method: M,
  params?: unknown,
): Promise<RpcResultMap[M]> {
  const res = await daemon.rpcRouter.dispatchRaw(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    { clientId: "test-cli-update", principal: { role: "local_owner", source: "internal" } },
  );
  if ("error" in res) {
    throw new Error(`RPC ${method} failed: ${res.error.message}`);
  }
  return res.result as RpcResultMap[M];
}

describe("t40: SemVer parsing & comparison helpers", () => {
  test("extractSemver parses prefixed and noisy CLI version strings", () => {
    expect(extractSemver("2.1.10")).toBe("2.1.10");
    expect(extractSemver("v1.2.3")).toBe("1.2.3");
    expect(extractSemver("claude 2.1.10 (Claude Code)")).toBe("2.1.10");
    expect(extractSemver("opencode 0.14.2-beta.1+sha.abc")).toBe("0.14.2-beta.1+sha.abc");
    expect(extractSemver("installed")).toBeNull();
    expect(extractSemver("")).toBeNull();
    expect(extractSemver(null)).toBeNull();
  });

  test("compareSemver and isVersionNewer follow SemVer 2.0.0 precedence", () => {
    expect(compareSemver("1.0.0", "1.0.1")).toBe(-1);
    expect(compareSemver("1.9.0", "1.10.0")).toBe(-1);
    expect(compareSemver("2.0.0", "1.99.99")).toBe(1);
    expect(compareSemver("1.2.3", "1.2.3")).toBe(0);
    expect(compareSemver("1.0.0-beta.1", "1.0.0")).toBe(-1);
    expect(compareSemver("1.0.0-alpha.2", "1.0.0-alpha.10")).toBe(-1);
    expect(compareSemver("1.0.0-1", "1.0.0-alpha")).toBe(-1);
    expect(compareSemver("1.0.0+build.1", "1.0.0+build.2")).toBe(0);

    expect(isVersionNewer("1.0.0", "1.0.1")).toBe(true);
    expect(isVersionNewer("v2.1.9", "2.1.10")).toBe(true);
    expect(isVersionNewer("1.0.0-rc.1", "1.0.0")).toBe(true);
    expect(isVersionNewer("1.0.1", "1.0.1")).toBe(false);
    expect(isVersionNewer("2.0.0", "1.9.9")).toBe(false);
    expect(isVersionNewer("1.0.0", "1.0.0-beta.1")).toBe(false);
    expect(isVersionNewer(null, "1.0.1")).toBe(false);
    expect(isVersionNewer("1.0.0", null)).toBe(false);
  });

  test("resolveCliUpdateCommand returns transparent commands for all 4 CLIs", () => {
    expect(
      resolveCliUpdateCommand("claude", "C:\\Users\\demo\\.local\\bin\\claude.exe").command,
    ).toBe("claude update");
    expect(
      resolveCliUpdateCommand("claude", "C:\\Users\\demo\\AppData\\Roaming\\npm\\claude.cmd")
        .command,
    ).toBe("npm install -g @anthropic-ai/claude-code@latest");
    expect(resolveCliUpdateCommand("codex", null).command).toBe(
      "npm install -g @openai/codex@latest",
    );
    expect(resolveCliUpdateCommand("opencode", null).command).toBe(
      "npm install -g opencode-ai@latest",
    );
    expect(resolveCliUpdateCommand("antigravity", null).command).toBe("agy update");
  });

  test("buildWindowsBatchSpawnArgv and resolveWindowsCliExecutable safely wrap spaced Windows .cmd/.bat paths with call", () => {
    const npmCmd = "C:\\Program Files\\nodejs\\npm.cmd";
    const updateArgs = ["install", "-g", "opencode-ai@latest"];

    expect(buildWindowsBatchSpawnArgv(npmCmd, updateArgs)).toEqual([
      "cmd.exe",
      "/d",
      "/s",
      "/c",
      "call",
      npmCmd,
      ...updateArgs,
    ]);

    expect(resolveWindowsCliExecutable(npmCmd, updateArgs, "win32")).toEqual({
      cmd: ["cmd.exe", "/d", "/s", "/c", "call", npmCmd, ...updateArgs],
      displayPath: npmCmd,
    });

    const spacedBat = "C:\\Program Files (x86)\\Custom Tools\\update.bat";
    expect(resolveWindowsCliExecutable(spacedBat, ["--version"], "win32")).toEqual({
      cmd: ["cmd.exe", "/d", "/s", "/c", "call", spacedBat, "--version"],
      displayPath: spacedBat,
    });

    const spacedPs1 = "C:\\Program Files\\OpenCode\\opencode.ps1";
    expect(resolveWindowsCliExecutable(spacedPs1, ["--version"], "win32")).toEqual({
      cmd: [
        "powershell.exe",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        spacedPs1,
        "--version",
      ],
      displayPath: spacedPs1,
    });

    const spacedExe = "C:\\Program Files\\Claude\\claude.exe";
    expect(resolveWindowsCliExecutable(spacedExe, ["update"], "win32")).toEqual({
      cmd: [spacedExe, "update"],
      displayPath: spacedExe,
    });

    expect(resolveWindowsCliExecutable("/usr/local/bin/npm", updateArgs, "linux")).toEqual({
      cmd: ["/usr/local/bin/npm", ...updateArgs],
      displayPath: "/usr/local/bin/npm",
    });
  });

  test("defaultRunUpdateCommand executes spaced Windows .cmd paths without cmd.exe quote stripping", async () => {
    if (process.platform !== "win32") return;

    const baseDir = mkdtempSync(join(tmpdir(), "anna-t40-win-cmd-"));
    try {
      const spacedDir = join(baseDir, "Program Files (x86)", "nodejs mock");
      mkdirSync(spacedDir, { recursive: true });

      const fakeNpmCmd = join(spacedDir, "npm.cmd");
      writeFileSync(
        fakeNpmCmd,
        "@echo off\r\necho ARG1=%~1\r\necho ARG2=%~2\r\necho ARG3=%~3\r\n",
        "utf8",
      );

      const okRes = await defaultRunUpdateCommand({
        cli: "opencode",
        command: "npm install -g opencode-ai@latest",
        argv: [fakeNpmCmd, "install", "-g", "opencode-ai@latest"],
        timeoutMs: 10_000,
      });
      expect(okRes.exitCode).toBe(0);
      expect(okRes.stderr.trim()).toBe("");
      expect(okRes.stdout).toContain("ARG1=install");
      expect(okRes.stdout).toContain("ARG2=-g");
      expect(okRes.stdout).toContain("ARG3=opencode-ai@latest");

      const spacedArgRes = await defaultRunUpdateCommand({
        cli: "claude",
        command: "npm install -g @anthropic-ai/claude-code@latest",
        argv: [fakeNpmCmd, "install", "C:\\My Dir\\pkg", "@anthropic-ai/claude-code@latest"],
        timeoutMs: 10_000,
      });
      expect(spacedArgRes.exitCode).toBe(0);
      expect(spacedArgRes.stdout).toContain("ARG2=C:\\My Dir\\pkg");
      expect(spacedArgRes.stdout).toContain("ARG3=@anthropic-ai/claude-code@latest");

      const failCmd = join(spacedDir, "fail.cmd");
      writeFileSync(failCmd, "@echo off\r\necho boom 1>&2\r\nexit /b 42\r\n", "utf8");
      const failRes = await defaultRunUpdateCommand({
        cli: "codex",
        command: "npm install -g @openai/codex@latest",
        argv: [failCmd, "install", "-g", "@openai/codex@latest"],
        timeoutMs: 10_000,
      });
      expect(failRes.exitCode).toBe(42);
      expect(failRes.stderr).toContain("boom");
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });
});

describe("t40: CliUpdateService detection, caching, degradation & idle-safe updates", () => {
  test("detects newer versions, respects 30-min cache, and skips cache on force=true", async () => {
    let clock = 1_700_000_000_000;
    const registry = makeFakeRegistry([
      makeSupply("claude", "1.2.0", "C:\\Users\\demo\\AppData\\Roaming\\npm\\claude.cmd"),
      makeSupply("antigravity", "0.9.5", "C:\\Users\\demo\\AppData\\Local\\agy\\bin\\agy.exe"),
      makeSupply("codex", "0.50.0", "C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd"),
      makeSupply("opencode", "0.14.0", "C:\\Users\\demo\\AppData\\Roaming\\npm\\opencode.ps1"),
    ]);
    const { journal, events } = makeFakeJournal();

    let fetchCount = 0;
    const latestMap: Partial<Record<CliDriverId, string | null>> = {
      claude: "1.3.0",
      antigravity: null, // internal CLI without public npm source
      codex: "0.50.0",
      opencode: "0.15.1",
    };

    const service = new CliUpdateService({
      cliRegistry: registry,
      journal,
      isCliBusy: () => false,
      now: () => clock,
      cacheTtlMs: 30 * 60_000,
      fetchLatestVersion: async (cli) => {
        fetchCount++;
        return latestMap[cli] ?? null;
      },
    });

    const expectedTotal = CLI_DRIVER_IDS.length;
    const first = await service.checkUpdates();
    expect(first).toHaveLength(expectedTotal);
    expect(fetchCount).toBe(expectedTotal);

    const claude = first.find((u) => u.cli === "claude")!;
    expect(claude.installedVersion).toBe("1.2.0");
    expect(claude.latestVersion).toBe("1.3.0");
    expect(claude.updateAvailable).toBe(true);
    expect(claude.status).toBe("idle");
    expect(claude.error).toBeNull();
    expect(claude.checkedAt).toBe(clock);

    const agy = first.find((u) => u.cli === "antigravity")!;
    expect(agy.installedVersion).toBe("0.9.5");
    expect(agy.latestVersion).toBeNull();
    expect(agy.updateAvailable).toBe(false);
    expect(agy.updateCommand).toBe("agy update");
    expect(agy.status).toBe("idle");
    expect(agy.error).toBeNull();

    const codex = first.find((u) => u.cli === "codex")!;
    expect(codex.updateAvailable).toBe(false);

    const opencode = first.find((u) => u.cli === "opencode")!;
    expect(opencode.updateAvailable).toBe(true);

    expect(events.some((e) => e.type === "cli.updatesChanged")).toBe(true);

    // Within 30 min cache window -> no new fetch calls
    clock += 10 * 60_000;
    await service.checkUpdates();
    expect(fetchCount).toBe(expectedTotal);

    // force: true -> skips cache and fetches latest again
    latestMap.codex = "0.51.0";
    const forced = await service.checkUpdates({ cli: "codex", force: true });
    expect(fetchCount).toBe(expectedTotal + 1);
    expect(forced).toHaveLength(1);
    expect(forced[0]!.latestVersion).toBe("0.51.0");
    expect(forced[0]!.updateAvailable).toBe(true);

    // Past 30 min TTL -> cache expires automatically
    clock += 31 * 60_000;
    await service.checkUpdates({ cli: "claude" });
    expect(fetchCount).toBe(expectedTotal + 2);

    service.stop();
  });

  test("gracefully degrades on network errors, timeouts, and internal non-npm CLI", async () => {
    const registry = makeFakeRegistry([
      makeSupply("claude", "1.0.0"),
      makeSupply("antigravity", "0.9.0"),
      makeSupply("codex", "0.40.0"),
      makeSupply("opencode", "0.10.0"),
    ]);

    // Verify defaultFetchLatestVersion returns null immediately for antigravity
    const agyDefault = await defaultFetchLatestVersion("antigravity", {
      timeoutMs: 5000,
      signal: new AbortController().signal,
    });
    expect(agyDefault).toBeNull();

    const service = new CliUpdateService({
      cliRegistry: registry,
      isCliBusy: () => false,
      fetchTimeoutMs: 40,
      fetchLatestVersion: async (cli, ctx) => {
        if (cli === "claude") {
          throw new Error("ECONNREFUSED registry.npmjs.org");
        }
        if (cli === "codex") {
          // Hang longer than fetchTimeoutMs -> should time out gracefully
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 500);
            ctx.signal.addEventListener("abort", () => {
              clearTimeout(t);
              resolve();
            });
          });
          return "9.9.9";
        }
        if (cli === "antigravity") {
          return null;
        }
        return "0.11.0";
      },
    });

    const updates = await service.checkUpdates();
    expect(updates).toHaveLength(CLI_DRIVER_IDS.length);

    const claude = updates.find((u) => u.cli === "claude")!;
    expect(claude.updateAvailable).toBe(false);
    expect(claude.latestVersion).toBeNull();
    expect(claude.status).toBe("idle");
    expect(claude.error).toContain("ECONNREFUSED");

    const codex = updates.find((u) => u.cli === "codex")!;
    expect(codex.updateAvailable).toBe(false);
    expect(codex.latestVersion).toBeNull();
    expect(codex.status).toBe("idle");
    expect(codex.error).toContain("timed out");

    const agy = updates.find((u) => u.cli === "antigravity")!;
    expect(agy.updateAvailable).toBe(false);
    expect(agy.latestVersion).toBeNull();
    expect(agy.updateCommand).toBe("agy update");
    expect(agy.error).toBeNull();

    const opencode = updates.find((u) => u.cli === "opencode")!;
    expect(opencode.updateAvailable).toBe(true);
    expect(opencode.latestVersion).toBe("0.11.0");

    service.stop();
  });

  test("executes update immediately in background when CLI is idle and refreshes CliRegistry", async () => {
    const registry = makeFakeRegistry([
      makeSupply("claude", "1.2.0", "C:\\Users\\demo\\AppData\\Roaming\\npm\\claude.cmd"),
      makeSupply("antigravity", "0.9.0"),
      makeSupply("codex", "0.50.0"),
      makeSupply("opencode", "0.14.0"),
    ]);
    const { journal, events } = makeFakeJournal();

    const ranCommands: CliUpdateCommandRequest[] = [];
    const service = new CliUpdateService({
      cliRegistry: registry,
      journal,
      isCliBusy: () => false,
      fetchLatestVersion: async (cli) => (cli === "claude" ? "1.3.0" : null),
      runUpdateCommand: async (req) => {
        ranCommands.push(req);
        // Simulate CLI binary upgraded on disk
        registry.setVersion("claude", "1.3.0");
        return { exitCode: 0, stdout: "added 1 package", stderr: "" };
      },
    });

    await service.checkUpdates({ cli: "claude" });
    expect(service.getUpdateInfo("claude").updateAvailable).toBe(true);

    const res = await service.requestUpdate("claude");
    expect(res.queuedUntilIdle).toBe(false);
    expect(res.update.status).toBe("updating");

    // Idempotent while updating
    const dup = await service.requestUpdate("claude");
    expect(dup.queuedUntilIdle).toBe(false);
    expect(dup.update.status).toBe("updating");

    await service.waitForPendingUpdates("claude");

    expect(ranCommands).toHaveLength(1);
    expect(ranCommands[0]!.command).toBe("npm install -g @anthropic-ai/claude-code@latest");
    expect(registry.getStats().forceListCalls).toBeGreaterThanOrEqual(1);

    const finalInfo = service.getUpdateInfo("claude");
    expect(finalInfo.status).toBe("updated");
    expect(finalInfo.installedVersion).toBe("1.3.0");
    expect(finalInfo.updateAvailable).toBe(false);
    expect(finalInfo.error).toBeNull();

    const claudeStatuses = events.map(
      (e) => e.payload.updates.find((u) => u.cli === "claude")!.status,
    );
    expect(claudeStatuses).toContain("updating");
    expect(claudeStatuses[claudeStatuses.length - 1]).toBe("updated");

    service.stop();
  });

  test("marks status=error when background update command fails", async () => {
    const registry = makeFakeRegistry([
      makeSupply("codex", "0.50.0"),
      makeSupply("claude", "1.0.0"),
      makeSupply("antigravity", "0.9.0"),
      makeSupply("opencode", "0.14.0"),
    ]);
    const { journal } = makeFakeJournal();

    const service = new CliUpdateService({
      cliRegistry: registry,
      journal,
      isCliBusy: () => false,
      runUpdateCommand: async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "npm ERR! EACCES permission denied",
      }),
    });

    const res = await service.requestUpdate("codex");
    expect(res.queuedUntilIdle).toBe(false);
    expect(res.update.status).toBe("updating");

    await service.waitForPendingUpdates("codex");

    const after = service.getUpdateInfo("codex");
    expect(after.status).toBe("error");
    expect(after.error).toContain("EACCES permission denied");

    service.stop();
  });

  test("queues update as queued_idle while CLI is busy and auto-runs when CLI becomes idle", async () => {
    const registry = makeFakeRegistry([
      makeSupply("claude", "2.0.0", "C:\\Users\\demo\\.local\\bin\\claude.exe"),
      makeSupply("antigravity", "0.9.0"),
      makeSupply("codex", "0.50.0"),
      makeSupply("opencode", "0.14.0"),
    ]);
    const { journal, events } = makeFakeJournal();

    const busyClis = new Set<CliDriverId>(["claude"]);
    const ran: CliDriverId[] = [];

    const service = new CliUpdateService({
      cliRegistry: registry,
      journal,
      isCliBusy: (cli) => busyClis.has(cli),
      idlePollIntervalMs: 0, // disable timer so we explicitly verify hook-driven wakeup
      fetchLatestVersion: async (cli) => (cli === "claude" ? "2.1.0" : null),
      runUpdateCommand: async (req) => {
        ran.push(req.cli);
        registry.setVersion(req.cli, "2.1.0");
        return { exitCode: 0, stdout: "updated", stderr: "" };
      },
    });

    await service.checkUpdates({ cli: "claude" });

    // CLI is busy -> MUST queue without running update command
    const res = await service.requestUpdate("claude");
    expect(res.queuedUntilIdle).toBe(true);
    expect(res.update.status).toBe("queued_idle");
    expect(ran).toEqual([]);

    // Still busy -> onCliIdleCheck must NOT trigger early
    service.onCliIdleCheck("claude");
    expect(service.getUpdateInfo("claude").status).toBe("queued_idle");
    expect(ran).toEqual([]);

    // Turn ends -> CLI becomes idle -> onCliIdleCheck auto-launches update
    busyClis.delete("claude");
    service.onCliIdleCheck("claude");
    expect(service.getUpdateInfo("claude").status).toBe("updating");

    await service.waitForPendingUpdates("claude");

    expect(ran).toEqual(["claude"]);
    const final = service.getUpdateInfo("claude");
    expect(final.status).toBe("updated");
    expect(final.installedVersion).toBe("2.1.0");
    expect(final.updateAvailable).toBe(false);

    const statusTrail = events.map(
      (e) => e.payload.updates.find((u) => u.cli === "claude")!.status,
    );
    expect(statusTrail).toContain("queued_idle");
    expect(statusTrail).toContain("updating");
    expect(statusTrail[statusTrail.length - 1]).toBe("updated");

    service.stop();
  });
});

describe("t40: AnnaDaemon RPC & active-turn idle auto-update integration", () => {
  const tempDirs: string[] = [];
  const daemons: AnnaDaemon[] = [];

  afterEach(async () => {
    for (const d of daemons.splice(0)) {
      await d.stop().catch(() => {});
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cli.checkUpdates and cli.update respect real active ANNA turn and auto-run on turn end", async () => {
    const homeDir = mkdtempSync(join(tmpdir(), "anna-t40-"));
    tempDirs.push(homeDir);

    const ranUpdates: CliUpdateCommandRequest[] = [];
    const daemon = new AnnaDaemon({
      annaHome: homeDir,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      cliUpdateOptions: {
        idlePollIntervalMs: 0, // verify turn-completion hook triggers without relying on polling
        fetchLatestVersion: async (cli) => {
          if (cli === "claude") return "9.9.9";
          if (cli === "codex") return "8.8.8";
          return null;
        },
        runUpdateCommand: async (req) => {
          ranUpdates.push(req);
          if (req.cli === "claude") fakeSupply.setVersion("claude", "9.9.9");
          if (req.cli === "codex") fakeSupply.setVersion("codex", "8.8.8");
          return { exitCode: 0, stdout: "ok", stderr: "" };
        },
      },
    });
    daemons.push(daemon);

    // Deterministic CLI supply stub so integration test does not spawn real local CLI binaries
    const fakeSupply = makeFakeRegistry([
      makeSupply("claude", "1.0.0", "C:\\Users\\demo\\.local\\bin\\claude.exe"),
      makeSupply("antigravity", "0.9.0", "C:\\Users\\demo\\AppData\\Local\\agy\\bin\\agy.exe"),
      makeSupply("codex", "0.50.0", "C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd"),
      makeSupply("opencode", "0.14.0", "C:\\Users\\demo\\AppData\\Roaming\\npm\\opencode.ps1"),
    ]);
    daemon.cliRegistry.list = (force?: boolean) => fakeSupply.list(force);
    daemon.cliRegistry.getDriver = (id: CliDriverId, force?: boolean) =>
      fakeSupply.getDriver(id, force);
    daemon.cliRegistry.refreshInstalledVersions = (force?: boolean) => fakeSupply.list(force);

    daemon.start();

    // Ensure ANNA runs on claude
    daemon.repos.settings.setAnnaCliDriver("claude");

    // Capture live cli.updatesChanged broadcasts from the daemon EventJournal
    const broadcastSnapshots: CliUpdateInfoDTO[][] = [];
    const unsub = daemon.journal.subscribe((ev) => {
      if (ev.type === "cli.updatesChanged") {
        broadcastSnapshots.push(ev.payload.updates);
      }
    });

    // 1. RPC cli.checkUpdates
    const checkRes = await rpcCall(daemon, "cli.checkUpdates", { force: true });
    expect(checkRes.updates).toHaveLength(CLI_DRIVER_IDS.length);
    expect(checkRes.updates.find((u) => u.cli === "claude")?.latestVersion).toBe("9.9.9");
    expect(checkRes.updates.find((u) => u.cli === "antigravity")?.updateAvailable).toBe(false);
    expect(checkRes.updates.find((u) => u.cli === "antigravity")?.updateCommand).toBe("agy update");

    // 2. Start a controlled in-flight ANNA turn on claude (simulating an active agent)
    let releaseTurn!: () => void;
    let markTurnEntered!: () => void;
    const turnEntered = new Promise<void>((r) => {
      markTurnEntered = r;
    });
    const turnGate = new Promise<void>((r) => {
      releaseTurn = r;
    });
    let turnAborted = false;

    daemon.driverFactory.setDriverOverride(
      "claude",
      new ContractFixtureCliDriver("claude", async (req) => {
        markTurnEntered();
        req.signal?.addEventListener("abort", () => {
          turnAborted = true;
        });
        await turnGate;
        return {
          text: "ANNA turn finished cleanly",
          externalSid: "claude-sid-t40",
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      }),
    );

    const turnPromise = daemon.annaService.runAnnaTurn({
      prompt: "Long running analysis task",
      turnId: "turn-t40-busy",
    });
    await turnEntered;

    // 3. While claude turn is active: claude is busy, codex is idle
    expect(daemon.isCliBusy("claude")).toBe(true);
    expect(daemon.isCliBusy("codex")).toBe(false);

    // 4. Calling cli.update for busy claude -> queued_idle, NEVER interrupts turn!
    const busyUpdateRes = await rpcCall(daemon, "cli.update", { cli: "claude" });
    expect(busyUpdateRes.queuedUntilIdle).toBe(true);
    expect(busyUpdateRes.update.status).toBe("queued_idle");
    expect(turnAborted).toBe(false);
    expect(ranUpdates.filter((r) => r.cli === "claude")).toHaveLength(0);

    // 5. Meanwhile, calling cli.update for idle codex -> starts immediately!
    const idleUpdateRes = await rpcCall(daemon, "cli.update", { cli: "codex" });
    expect(idleUpdateRes.queuedUntilIdle).toBe(false);
    expect(idleUpdateRes.update.status).toBe("updating");
    await daemon.cliUpdateService.waitForPendingUpdates("codex");
    expect(ranUpdates.filter((r) => r.cli === "codex")).toHaveLength(1);
    expect(daemon.cliUpdateService.getUpdateInfo("codex").status).toBe("updated");

    // claude is STILL queued_idle because its turn has not ended yet
    expect(daemon.cliUpdateService.getUpdateInfo("claude").status).toBe("queued_idle");

    // 6. Release the active claude turn -> once settled, hook automatically launches update!
    releaseTurn();
    const reply = await turnPromise;
    expect(reply).toBe("ANNA turn finished cleanly");
    expect(turnAborted).toBe(false);
    expect(daemon.isCliBusy("claude")).toBe(false);

    await daemon.cliUpdateService.waitForPendingUpdates("claude");

    expect(ranUpdates.filter((r) => r.cli === "claude")).toHaveLength(1);
    expect(daemon.cliUpdateService.getUpdateInfo("claude").status).toBe("updated");

    // Verify full lifecycle broadcast for claude: queued_idle -> updating -> updated
    const claudeTrail = broadcastSnapshots.map(
      (list) => list.find((u) => u.cli === "claude")!.status,
    );
    const qIdx = claudeTrail.indexOf("queued_idle");
    const uIdx = claudeTrail.indexOf("updating", qIdx + 1);
    const doneIdx = claudeTrail.indexOf("updated", uIdx + 1);
    expect(qIdx).toBeGreaterThanOrEqual(0);
    expect(uIdx).toBeGreaterThan(qIdx);
    expect(doneIdx).toBeGreaterThan(uIdx);

    unsub();
  });
});
