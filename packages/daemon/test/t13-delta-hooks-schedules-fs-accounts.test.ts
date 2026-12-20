import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PermissionMode } from "@anna/shared";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T13: Delta Capabilities (Bypass Mode, Primary CLIs, Local FS, Bot Groups, Hooks, Croner Schedules, CLI Accounts, Attachments & ACP SDK)", () => {
  test("T13.1: Claude Code & Antigravity first-class priority, default bypass mode, settings & characters", async () => {
    const receivedPermModes: Array<PermissionMode | undefined> = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        receivedPermModes.push(req.permissionMode);
        return {
          text: `OK perm=${req.permissionMode}`,
          externalSid: "sid-bypass-1",
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Primary priority: claude and antigravity are listed first as tier='primary' and detected on this Windows machine
      const supply = await client.call("cli.list", { forceRefresh: true });
      expect(supply.drivers[0]!.id).toBe("claude");
      expect(supply.drivers[0]!.tier).toBe("primary");
      expect(supply.drivers[0]!.installed).toBe(true);
      expect(supply.drivers[1]!.id).toBe("antigravity");
      expect(supply.drivers[1]!.tier).toBe("primary");
      expect(supply.drivers[1]!.installed).toBe(true);

      // 2. Settings default permissionMode === 'bypass' + modelCatalog with visibleInPicker/favorite
      const { settings } = await client.call("settings.get", {});
      expect(settings.permissionMode).toBe("bypass");
      expect(settings.annaBotSettings.permissionMode).toBe("bypass");
      expect(settings.modelCatalog.claude?.[0]?.visibleInPicker).toBe(true);
      expect(typeof settings.modelCatalog.claude?.[0]?.favorite).toBe("boolean");

      // Update settings (favoriteModels + custom annaBotSettings)
      const updated = await client.call("settings.update", {
        favoriteModels: ["claude:claude-opus-4-6", "antigravity:gemini-3-pro-high"],
        annaBotSettings: {
          systemPrompt: "Custom ANNA Global Prompt",
        },
      });
      expect(updated.settings.annaBotSettings.systemPrompt).toBe("Custom ANNA Global Prompt");
      expect(updated.settings.favoriteModels).toContain("antigravity:gemini-3-pro-high");

      // Send chat to ANNA and verify driver received permissionMode='bypass'
      await client.call("chat.send", { channel: "anna", text: "Ping bypass check" });
      await waitUntil(() => receivedPermModes.length > 0);
      expect(receivedPermModes[0]).toBe("bypass");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T13.2: Local disk fs.listDrives/listDir/readFile & worktree.listFiles/readFile (code/md/png + traversal guard)", async () => {
    const env = await createTestDaemon();
    try {
      const tinyPngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const repoDir = await createTestGitRepo(env.tempRoot, "FsRepo", {
        "src/app.ts": "export const version = 2;\n",
        "docs/GUIDE.md": "# Guide\nHello ANNA\n",
      });
      mkdirSync(join(repoDir, "assets"), { recursive: true });
      writeFileSync(join(repoDir, "assets", "dot.png"), Buffer.from(tinyPngBase64, "base64"));

      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Dynamic local drives on Windows
      const drivesRes = await client.call("fs.listDrives", {});
      expect(drivesRes.drives.length).toBeGreaterThan(0);
      if (process.platform === "win32") {
        expect(drivesRes.drives.some((d) => d.path === "C:\\")).toBe(true);
      }

      // 2. fs.listDir & fs.readFile for code, md, and binary image
      const dirRes = await client.call("fs.listDir", { path: repoDir });
      expect(dirRes.entries.some((e) => e.name === "src" && e.kind === "dir")).toBe(true);
      const mdRes = await client.call("fs.readFile", { path: join(repoDir, "docs", "GUIDE.md") });
      expect(mdRes.kind).toBe("md");
      expect(mdRes.content).toContain("Hello ANNA");
      const imgRes = await client.call("fs.readFile", { path: join(repoDir, "assets", "dot.png") });
      expect(imgRes.kind).toBe("img");
      expect(imgRes.mimeType).toBe("image/png");
      expect(imgRes.dataBase64).toBe(tinyPngBase64);
      expect(imgRes.dataUrl).toBe(`data:image/png;base64,${tinyPngBase64}`);

      // 3. Worktree scoped read-only browsing + path traversal rejection
      const { project } = await client.call("project.create", { name: "FsRepo", rootPath: repoDir });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Browse test",
        cliDriver: "claude",
      });

      const wtFiles = await client.call("worktree.listFiles", {
        subAgentId: subAgent.id,
        relPath: "src",
      });
      expect(wtFiles.entries.some((e) => e.name === "app.ts" && e.kind === "code")).toBe(true);

      const wtCode = await client.call("worktree.readFile", {
        subAgentId: subAgent.id,
        filePath: "src/app.ts",
      });
      expect(wtCode.language).toBe("typescript");
      expect(wtCode.content).toContain("version = 2");

      await expect(
        client.call("worktree.readFile", {
          subAgentId: subAgent.id,
          filePath: "../../../Windows/win.ini",
        }),
      ).rejects.toThrow(/escapes worktree/);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T13.3: Bot groups, ops/daily non-git bots, archive/restore/delete & Composer attachments", async () => {
    const promptsSeen: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        promptsSeen.push(req.prompt);
        return {
          text: "Received attachments",
          externalSid: "sid-att-1",
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Fresh init has ZERO preset bot groups; users create groups freely and new bots default to groupId: null
      const groups1 = await client.call("botGroup.list", {});
      expect(groups1.groups).toEqual([]);

      const ungroupedBot = await client.call("project.create", {
        name: "UngroupedDaily",
        botKind: "daily",
      });
      expect(ungroupedBot.project.groupId).toBeNull();

      const primaryGrp = await client.call("botGroup.create", { name: "主力组", kind: "dev" });
      const createdGrp = await client.call("botGroup.create", { name: "实验组", kind: "ops" });
      expect(createdGrp.group.name).toBe("实验组");
      await client.call("botGroup.rename", { groupId: createdGrp.group.id, name: "巡检组" });

      // 2. Create an 'ops' bot WITHOUT rootPath -> must NOT force git init!
      const opsBot = await client.call("project.create", {
        name: "ServerMonitor",
        botKind: "ops",
        groupId: createdGrp.group.id,
        avatarId: "bot-03",
        systemPrompt: "负责每日服务器巡检",
        modelConfig: { cli: "antigravity", modelId: "gemini-3-pro-high", thinking: "high" },
      });
      expect(opsBot.project.botKind).toBe("ops");
      expect(opsBot.project.groupId).toBe(createdGrp.group.id);
      expect(existsSync(join(opsBot.project.rootPath, ".git"))).toBe(false);

      // Delete group migrates bot to fallback group
      await client.call("botGroup.delete", {
        groupId: createdGrp.group.id,
        migrateToGroupId: primaryGrp.group.id,
      });
      const migratedBot = await client.call("project.get", { projectId: opsBot.project.id });
      expect(migratedBot.project.groupId).toBe(primaryGrp.group.id);

      // 3. Archive & restore bot; ANNA global bot is protected from archive/delete
      await client.call("project.archive", { projectId: opsBot.project.id });
      const activeOnly = await client.call("project.list", { includeArchived: false });
      expect(activeOnly.projects.some((p) => p.id === opsBot.project.id)).toBe(false);

      const restored = await client.call("project.restore", { projectId: opsBot.project.id });
      expect(restored.project.archived).toBe(false);

      await expect(client.call("project.archive", { projectId: "anna" })).rejects.toThrow();
      await expect(client.call("project.delete", { projectId: "anna" })).rejects.toThrow();

      // 4. Composer attachments saved to .anna/uploads/ and forwarded in prompt to CLI
      const tinyPng =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const sent = await client.call("chat.send", {
        channel: "project",
        projectId: opsBot.project.id,
        text: "请分析这张截图报错",
        attachments: [
          {
            id: "att-1",
            name: "error-shot.png",
            kind: "image",
            mimeType: "image/png",
            dataUrl: tinyPng,
          },
        ],
      });
      expect(sent.message!.attachments?.length).toBe(1);
      expect(sent.message!.attachments?.[0]?.path).toBeTruthy();
      expect(existsSync(sent.message!.attachments![0]!.path!)).toBe(true);

      await waitUntil(() => promptsSeen.some((p) => p.includes("error-shot.png")));
      expect(promptsSeen.some((p) => p.includes("[Attached Files]"))).toBe(true);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T13.4: Event Hooks (auto-trigger + hook.test) & Croner Schedules (schedule.runNow + MCP anna_create_schedule)", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "HookSchedRepo");
      const markerFile = join(env.tempRoot, "hook-fired.txt");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "HookSchedRepo",
        rootPath: repoDir,
      });

      // 1. Create a shell hook on `worktree.setup` and test it via `hook.test`
      const upsertedHook = await client.call("hook.upsert", {
        scope: "project",
        projectId: project.id,
        name: "Record Setup Hook",
        event: "worktree.setup",
        actionType: "shell",
        targetValue: `Add-Content -Path "${markerFile}" -Value "FIRED:$env:ANNA_HOOK_EVENT"`,
        enabled: true,
      });
      expect(upsertedHook.hook.enabled).toBe(true);

      const testRes = await client.call("hook.test", { hookId: upsertedHook.hook.id });
      expect(testRes.status).toBe("ok");
      expect(readFileSync(markerFile, "utf8")).toContain("FIRED:worktree.setup");

      // Spawning a sub-agent automatically triggers the `worktree.setup` hook asynchronously
      await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Trigger Hook Worker",
        cliDriver: "claude",
      });
      await waitUntil(() => {
        let text: string;
        try {
          text = readFileSync(markerFile, "utf8");
        } catch (err) {
          // Windows: the hook's `Add-Content` may still hold the file → EBUSY means "not yet", retry.
          if ((err as NodeJS.ErrnoException).code === "EBUSY") return false;
          throw err;
        }
        return text.trim().split(/\r?\n/).length >= 2;
      });

      // 2. Croner-powered schedule: valid 5-field cron computes future nextRunAt; invalid cron rejected
      const schedRes = await client.call("schedule.upsert", {
        name: "每日巡检",
        targetKind: "project",
        projectId: project.id,
        triggerKind: "cron",
        cronExpr: "0 9 * * *",
        prompt: "巡检今日构建与未决决策卡",
        enabled: true,
      });
      expect(schedRes.schedule.nextRunAt).toBeGreaterThan(Date.now());

      await expect(
        client.call("schedule.upsert", {
          name: "Bad Cron",
          targetKind: "anna",
          triggerKind: "cron",
          cronExpr: "not-a-valid-cron",
          prompt: "fail",
        }),
      ).rejects.toThrow(/Invalid Cron/);

      // Run schedule immediately via `schedule.runNow`
      const runNowRes = await client.call("schedule.runNow", {
        scheduleId: schedRes.schedule.id,
      });
      expect(runNowRes.run.status).toBe("ok");
      expect(runNowRes.schedule.runCount).toBe(1);

      const runsHistory = await client.call("schedule.runs", {
        scheduleId: schedRes.schedule.id,
      });
      expect(runsHistory.runs.length).toBe(1);

      // 3. Create & list schedules via embedded MCP tools (`anna_create_schedule` / `anna_list_schedules`)
      const annaMcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const createMcpRes = await fetch(`${env.httpUrl}/mcp?st=${annaMcp.token}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "anna_create_schedule",
            arguments: {
              name: "口头创建心跳巡检",
              targetKind: "anna",
              triggerKind: "interval",
              intervalMinutes: 60,
              prompt: "每小时检查全部项目费用与卡死状态",
            },
          },
        }),
      });
      expect(createMcpRes.status).toBe(200);
      const listRes = await client.call("schedule.list", {});
      expect(listRes.schedules.some((s) => s.name === "口头创建心跳巡检")).toBe(true);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T13.5: Compliant single-active CLI accounts (logout-before-login mutual exclusion & Antigravity policy) + @agentclientprotocol/sdk stdio test", async () => {
    const env = await createTestDaemon();
    try {
      const invokedCmds: string[][] = [];
      env.daemon.cliAccountService.setCommandRunnerForTest({
        async runCommand(_exe, args) {
          invokedCmds.push(args);
          if (args[0] === "auth" && args[1] === "status") {
            return { exitCode: 0, stdout: "Logged in as alice@company.com (plan: Max)", stderr: "" };
          }
          if (args[0] === "auth" && args[1] === "login") {
            return { exitCode: 0, stdout: "Open https://auth.example.com/device to sign in", stderr: "" };
          }
          return { exitCode: 0, stdout: "Logged out", stderr: "" };
        },
      });

      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Check account status (also test frontend alias `cli.account.status`)
      const st = await client.call("cli.account.status", { cli: "claude" });
      expect(st.loggedIn).toBe(true);
      expect(st.currentEmail).toBe("alice@company.com");
      expect(st.accounts.filter((a) => a.isActive).length).toBe(1);

      // Register second inactive account and switch -> MUST invoke logout BEFORE login (strict single-active!)
      const second = env.daemon.repos.cliAccounts.registerInactive({
        driver: "claude",
        label: "Work Account",
        accountEmail: "bob@company.com",
      });
      invokedCmds.length = 0;

      const switched = await client.call("cli.switchAccount", {
        driver: "claude",
        accountId: second.id,
      });
      expect(switched.switched).toBe(true);
      expect(switched.loggedOutPrevious).toBe(true);
      expect(switched.authUrl).toBe("https://auth.example.com/device");
      expect(invokedCmds[0]).toEqual(["auth", "logout"]);
      expect(invokedCmds[1]).toEqual(["auth", "login"]);

      // Only 1 active account allowed in DB for claude
      const afterSwitch = env.daemon.repos.cliAccounts.listByDriver("claude");
      expect(afterSwitch.filter((a) => a.isActive).map((a) => a.id)).toEqual([second.id]);

      // Antigravity status only runs the local read-only `agy login --status` (never remote quota polling)
      invokedCmds.length = 0;
      const agyStatus = await client.call("cli.accountStatus", { driver: "antigravity" });
      expect(invokedCmds).toEqual([["login", "--status"]]);
      expect(agyStatus.loggedIn).toBe(false); // mock answers "Logged out"

      // 2. Official `@agentclientprotocol/sdk` ACP v1 stdio roundtrip in Bun (with bypass auto-approve)
      const acpSdkHref = import.meta.resolve("@agentclientprotocol/sdk");
      const mockAcpAgentScript = join(env.tempRoot, "mock-acp-agent.ts");
      writeFileSync(
        mockAcpAgentScript,
        `
import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(acpSdkHref)};

const writable = new WritableStream<Uint8Array>({
  write(chunk) { process.stdout.write(chunk); },
});
const readable = Bun.stdin.stream();
const stream = ndJsonStream(writable, readable);

const app = agent()
  .onRequest("initialize", async () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: {},
    agentInfo: { name: "mock-acp", version: "1.0.0" },
  }))
  .onRequest("session/new", async () => ({ sessionId: "acp-sdk-sid-42" }))
  .onRequest("session/prompt", async (ctx) => {
    const perm = await ctx.client.request("session/request_permission", {
      sessionId: ctx.params.sessionId,
      toolCall: { toolCallId: "tc1", title: "Run build" },
      options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }],
    });
    const outcome = (perm.outcome as { outcome: string }).outcome;
    await ctx.client.notify("session/update", {
      sessionId: ctx.params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "ACP_SDK_OK:" + outcome },
      },
    });
    return { stopReason: "end_turn" };
  });

const conn = app.connect(stream);
await conn.closed;
process.exit(0);
`,
        "utf8",
      );

      const acpDriver = new AcpStdioDriver();
      const bunExe = Bun.which("bun")!;
      const acpRes = await acpDriver.runAcpTurn(
        {
          cli: "antigravity",
          executablePath: bunExe,
          cwd: env.daemon.paths.annaHome,
          prompt: "Say hi over ACP SDK",
          permissionMode: "bypass",
          env: process.env as Record<string, string>,
          rawLogPath: join(env.tempRoot, "acp.jsonl"),
          processGuardKey: "acp-test",
          paths: env.daemon.paths,
          processRegistry: env.daemon.processRegistry,
          onEvent: () => {},
        },
        ["run", mockAcpAgentScript],
      );
      expect(acpRes.externalSid).toBe("acp-sdk-sid-42");
      expect(acpRes.text).toContain("ACP_SDK_OK:selected");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
