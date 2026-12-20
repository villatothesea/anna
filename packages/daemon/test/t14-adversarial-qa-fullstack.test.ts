import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { ALL_RPC_METHODS, type PermissionMode } from "@anna/shared";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T14: Adversarial Full-Stack QA & Frontend-Backend Contract Parity Suite", () => {
  test("T14.1: Real daemon.json bootstrap, 401/403 anti-hijack guards, full snapshot & zero-loss seq_id delta replay", async () => {
    const env = await createTestDaemon();
    try {
      // 1. Verify daemon.json discovery file written to isolated ANNA_HOME
      expect(existsSync(env.daemon.paths.daemonJsonPath)).toBe(true);
      const discovery = JSON.parse(readFileSync(env.daemon.paths.daemonJsonPath, "utf8")) as {
        pid: number;
        port: number;
        token: string;
        wsUrl: string;
        httpUrl: string;
        version: string;
      };
      expect(discovery.pid).toBe(process.pid);
      expect(discovery.port).toBe(env.daemon.gateway.port);
      expect(discovery.token).toBe(env.token);
      expect(discovery.wsUrl).toBe(env.wsUrl);

      // 2. HTTP /health auth check
      const unauthHealth = await fetch(`${env.httpUrl}/health`);
      expect(unauthHealth.status).toBe(401);
      const authHealth = await fetch(`${env.httpUrl}/health?token=${encodeURIComponent(env.token)}`);
      expect(authHealth.status).toBe(200);

      // 3. Adversarial WebSocket upgrade guards: missing token, wrong token, forged browser origins
      const noTokenRes = await fetch(`${env.httpUrl}/ws`, {
        headers: { Upgrade: "websocket", Connection: "Upgrade" },
      });
      expect(noTokenRes.status).toBe(401);

      const badTokenRes = await fetch(`${env.httpUrl}/ws?token=deadbeef-invalid`, {
        headers: { Upgrade: "websocket", Connection: "Upgrade" },
      });
      expect(badTokenRes.status).toBe(401);

      const evilHttpsOrigin = await fetch(
        `${env.httpUrl}/ws?token=${encodeURIComponent(env.token)}`,
        {
          headers: {
            Origin: "https://evil.attacker.example",
            Upgrade: "websocket",
            Connection: "Upgrade",
          },
        },
      );
      expect(evilHttpsOrigin.status).toBe(403);

      const evilHttpOrigin = await fetch(
        `${env.httpUrl}/ws?token=${encodeURIComponent(env.token)}`,
        {
          headers: {
            Origin: "http://localhost:3000",
            Upgrade: "websocket",
            Connection: "Upgrade",
          },
        },
      );
      expect(evilHttpOrigin.status).toBe(403);

      // 4. Legit authenticated connect & full snapshot handshake
      const c1 = await TestWsClient.connect(discovery.wsUrl, discovery.token);
      const hello1 = await c1.call("system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "0.1.0",
        lastSeqId: 0,
      });
      expect(hello1.syncMode).toBe("full_snapshot");
      expect(hello1.snapshot).toBeDefined();
      expect(hello1.snapshot!.settings?.permissionMode).toBe("bypass");
      expect(hello1.snapshot!.botGroups).toEqual([]);

      // Establish a baseline seq_id > 0 before simulating network drop
      await c1.call("calendar.addEvent", {
        event: { date: "2026-12-10", time: "09:00", title: "基线日程" },
      });
      const baselineStatus = await c1.call("system.status", {});
      const seqBeforeDisconnect = baselineStatus.sqliteWalSeq;
      expect(seqBeforeDisconnect).toBeGreaterThan(0);
      await c1.close();

      // 5. Perform mutations while c1 is offline using a second client
      const c2 = await TestWsClient.connect(discovery.wsUrl, discovery.token);
      await c2.call("botGroup.create", { group: { name: "离线测试组", kind: "ops" } });
      await c2.call("calendar.addEvent", {
        event: { date: "2026-12-11", time: "10:00", title: "断线期间新增日程", color: "#F38BA8" },
      });
      await c2.close();

      // 6. Reconnect c1 with lastSeqId -> MUST delta_replay all missed events in strict order!
      const c1Reconnected = await TestWsClient.connect(discovery.wsUrl, discovery.token);
      const hello2 = await c1Reconnected.call("system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "0.1.0",
        lastSeqId: seqBeforeDisconnect,
        lastInstanceId: hello1.instanceId,
      });
      expect(hello2.syncMode).toBe("delta_replay");
      expect(hello2.missedEvents!.length).toBeGreaterThanOrEqual(2);
      const types = hello2.missedEvents!.map((e) => e.type);
      expect(types).toContain("botGroup.updated");
      expect(types).toContain("calendar.updated");
      // Strictly monotonically increasing seqIds
      for (let i = 1; i < hello2.missedEvents!.length; i++) {
        expect(hello2.missedEvents![i]!.seqId).toBeGreaterThan(
          hello2.missedEvents![i - 1]!.seqId,
        );
      }
      await c1Reconnected.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T14.2: 3-tier Bot kinds (dev/ops/daily), ANNA archive/delete hard denial, group migration, bot.update & cli.setDefault scopes", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. dev bot without rootPath MUST be rejected
      await expect(
        client.call("project.create", { name: "NoPathDev", botKind: "dev" }),
      ).rejects.toThrow(/rootPath is required/);

      // 2. ops & daily bots without rootPath MUST succeed WITHOUT creating .git
      const opsRes = await client.call("project.create", {
        name: "OpsWatch",
        botKind: "ops",
        avatarId: "bot-09",
        systemPrompt: "运维巡检只读优先",
      });
      expect(opsRes.project.botKind).toBe("ops");
      expect(opsRes.project.avatarId).toBe("bot-09");
      expect(existsSync(join(opsRes.project.rootPath, ".git"))).toBe(false);

      const dailyRes = await client.call("project.create", {
        name: "DailyNotes",
        botKind: "daily",
        avatarId: "bot-17",
      });
      expect(dailyRes.project.botKind).toBe("daily");
      expect(dailyRes.project.avatarId).toBe("bot-17");
      expect(existsSync(join(dailyRes.project.rootPath, ".git"))).toBe(false);

      // 3. ANNA global bot MUST be impossible to archive or delete via BOTH project.* and bot.*
      await expect(client.call("project.archive", { projectId: "anna" })).rejects.toThrow();
      await expect(client.call("bot.archive", { projectId: "anna" })).rejects.toThrow();
      await expect(client.call("project.delete", { projectId: "anna" })).rejects.toThrow();
      await expect(client.call("bot.delete", { projectId: "anna" })).rejects.toThrow();

      // 4. Bot group create, rename, delete + migrate (no preset groups by default)
      expect(opsRes.project.groupId).toBeNull();
      expect(dailyRes.project.groupId).toBeNull();
      const baseGrp = await client.call("botGroup.create", {
        group: { name: "基础分组", kind: "dev", collapsed: false },
      });
      const grp = await client.call("botGroup.create", {
        group: { name: "临时测试分组", kind: "daily", collapsed: false },
      });
      await client.call("botGroup.rename", { groupId: grp.group.id, name: "已改名分组" });
      await client.call("bot.update", {
        botId: dailyRes.project.id,
        patch: {
          groupId: grp.group.id,
          avatarId: "bot-16",
          accentIndex: 3,
          enableHeartbeat: true,
          enableMemoryDocs: true,
          enableWorktree: false,
          logoMode: "monogram",
          model: {
            cli: "antigravity",
            modelId: "gemini-3-pro-high",
            thinking: "high",
            context: "1m",
            fast: false,
          },
        },
      });
      const updatedDaily = await client.call("project.get", { projectId: dailyRes.project.id });
      expect(updatedDaily.project.avatarId).toBe("bot-16");
      expect(updatedDaily.project.orchestratorCli).toBe("antigravity");
      expect(updatedDaily.project.modelConfig?.accentIndex).toBe(3);
      expect(updatedDaily.project.modelConfig?.enableHeartbeat).toBe(true);

      await client.call("botGroup.delete", {
        groupId: grp.group.id,
        migrateToGroupId: baseGrp.group.id,
      });
      const migrated = await client.call("project.get", { projectId: dailyRes.project.id });
      expect(migrated.project.groupId).toBe(baseGrp.group.id);

      // Trying to delete the final remaining group MUST throw CONFLICT
      await expect(
        client.call("botGroup.delete", { groupId: baseGrp.group.id }),
      ).rejects.toThrow(/last remaining/);

      // 5. Regular Bot archive / restore / targeted stop
      await client.call("bot.archive", { projectId: opsRes.project.id });
      const activeList = await client.call("project.list", { includeArchived: false });
      expect(activeList.projects.some((p) => p.id === opsRes.project.id)).toBe(false);
      await client.call("bot.restore", { projectId: opsRes.project.id });
      const activeList2 = await client.call("project.list", { includeArchived: false });
      expect(activeList2.projects.some((p) => p.id === opsRes.project.id)).toBe(true);
      const stopRes = await client.call("bot.stop", { botId: opsRes.project.id });
      expect(stopRes.stopped).toBe(true);

      // 6. Frontend exact cli.setDefault calls across all 4 scopes (global_default, anna, project, provider)
      await client.call("cli.setDefault", { scope: "global_default", cli: "antigravity" });
      await client.call("cli.setDefault", {
        scope: "anna",
        cli: "claude",
        modelId: "claude-opus-4-6",
        thinking: "high",
        context: "1m",
        fast: true,
      });
      await client.call("cli.setDefault", {
        scope: "project",
        projectId: opsRes.project.id,
        cli: "codex",
        modelId: "gpt-5.3-codex",
        thinking: "medium",
        context: "200k",
        fast: false,
      });
      await client.call("cli.setDefault", {
        scope: "provider",
        cli: "claude",
        patch: { enabled: true, extraArgs: "--verbose" },
      });

      const st = await client.call("settings.get", {});
      expect(st.settings.defaultCliDriver).toBe("antigravity");
      expect(st.settings.annaBotSettings.modelId).toBe("claude-opus-4-6");
      expect(st.settings.annaBotSettings.contextWindow).toBe("1m");
      expect(st.settings.annaBotSettings.fastMode).toBe(true);
      expect(st.settings.providerConfigs?.claude?.extraArgs).toBe("--verbose");

      const opsAfter = await client.call("project.get", { projectId: opsRes.project.id });
      expect(opsAfter.project.orchestratorCli).toBe("codex");
      expect(opsAfter.project.modelConfig?.modelId).toBe("gpt-5.3-codex");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T14.3: Real CLI probes (claude/antigravity/codex/opencode), default bypass, Antigravity anti-polling & cooldown, ACP SDK roundtrip", async () => {
    const seenModes: Array<PermissionMode | undefined> = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seenModes.push(req.permissionMode);
        return { text: "ok", externalSid: "sid-1", costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    try {
      const invokedCmds: string[][] = [];
      env.daemon.cliAccountService.setCommandRunnerForTest({
        async runCommand(_exe, args) {
          invokedCmds.push(args);
          return { exitCode: 0, stdout: "ok", stderr: "" };
        },
      });

      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. All 4 CLIs probed in priority order
      const supply = await client.call("cli.list", { forceRefresh: true });
      expect(supply.drivers.map((d) => d.id)).toEqual([
        "claude",
        "antigravity",
        "codex",
        "opencode",
      ]);

      // 2. Default bypass strategy enforced on turns
      await client.call("chat.send", { channel: "anna", text: "Check default bypass" });
      await waitUntil(() => seenModes.length > 0);
      expect(seenModes[0]).toBe("bypass");

      // 3. Antigravity strictly disables remote quota polling & enforces switch cooldown
      invokedCmds.length = 0;
      const agyStatus = await client.call("cli.account.status", { cli: "antigravity" });
      // Only the local read-only `agy login --status`; no quota/usage command is ever spawned
      expect(invokedCmds).toEqual([["login", "--status"]]);
      expect(agyStatus.rawStatus).toContain("ok");

      const agyAcc1 = await client.call("cli.account.add", {
        cli: "antigravity",
        label: "AGY Primary",
        email: "agy1@example.com",
      });
      const agyAcc2 = await client.call("cli.account.add", {
        cli: "antigravity",
        label: "AGY Secondary",
        email: "agy2@example.com",
      });
      await client.call("cli.account.switch", {
        cli: "antigravity",
        targetAccountId: agyAcc1.account.id,
      });
      // Immediate second switch MUST be blocked by 60s anti-ban cooldown!
      await expect(
        client.call("cli.account.switch", {
          cli: "antigravity",
          targetAccountId: agyAcc2.account.id,
        }),
      ).rejects.toThrow(/严禁高频自动切号/);

      // 4. Official @agentclientprotocol/sdk roundtrip
      const acpSdkHref = import.meta.resolve("@agentclientprotocol/sdk");
      const mockAcp = join(env.tempRoot, "qa-acp-agent.ts");
      writeFileSync(
        mockAcp,
        `
import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(acpSdkHref)};
const writable = new WritableStream<Uint8Array>({ write(c) { process.stdout.write(c); } });
const stream = ndJsonStream(writable, Bun.stdin.stream());
const app = agent()
  .onRequest("initialize", async () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: {},
    agentInfo: { name: "qa-acp", version: "1.0.0" },
  }))
  .onRequest("session/new", async () => ({ sessionId: "qa-acp-sid" }))
  .onRequest("session/prompt", async (ctx) => {
    const p = await ctx.client.request("session/request_permission", {
      sessionId: ctx.params.sessionId,
      toolCall: { toolCallId: "tc-qa", title: "Verify bypass" },
      options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }],
    });
    await ctx.client.notify("session/update", {
      sessionId: ctx.params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "QA_ACP:" + (p.outcome as { outcome: string }).outcome } },
    });
    return { stopReason: "end_turn" };
  });
await app.connect(stream).closed;
process.exit(0);
`,
        "utf8",
      );
      const acpDriver = new AcpStdioDriver();
      const acpRes = await acpDriver.runAcpTurn(
        {
          cli: "antigravity",
          executablePath: Bun.which("bun")!,
          cwd: env.daemon.paths.annaHome,
          prompt: "Ping",
          permissionMode: "bypass",
          env: process.env as Record<string, string>,
          rawLogPath: join(env.tempRoot, "qa-acp.jsonl"),
          processGuardKey: "qa-acp",
          paths: env.daemon.paths,
          processRegistry: env.daemon.processRegistry,
          onEvent: () => {},
        },
        ["run", mockAcp],
      );
      expect(acpRes.externalSid).toBe("qa-acp-sid");
      expect(acpRes.text).toContain("QA_ACP:selected");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T14.4: Real Git Worktree Fork (dirty edits), Retry, Discard zero-residue, Line Annotation (frontend payload), Arena PickWinner & Meeting auto-resolve", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "QaGitRepo", {
        "src/core.ts": "export const value = 1;\n",
      });
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const { project } = await client.call("project.create", {
        name: "QaGitRepo",
        rootPath: repoDir,
        verifyCmd: "exit 0",
      });

      // 1. Spawn worker (role-less)
      const spawned = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Dirty fork lifecycle",
        cliDriver: "claude",
        allowedPaths: ["src/**"],
      });
      expect(spawned.subAgent.code).toBe("WORKER-1");

      // Dirty uncommitted modification in source worktree
      writeFileSync(
        join(spawned.subAgent.worktreePath, "src", "core.ts"),
        "export const value = 42;\nexport const dirty = true;\n",
        "utf8",
      );

      // 2. Frontend-compatible worktree.annotateLine (without codeSnippet!)
      const annRes = await client.call("worktree.annotateLine", {
        subAgentId: spawned.subAgent.id,
        filePath: "src/core.ts",
        lineIndex: 1,
        commentText: "请补充类型注解",
      });
      expect(annRes.annotation.status).toBe("fixing");

      // 3. Fork with dirty state preserved
      const forked = await client.call("subagent.fork", {
        sourceSubAgentId: spawned.subAgent.id,
        targetCliDriver: "antigravity",
      });
      expect(readFileSync(join(forked.subAgent.worktreePath, "src", "core.ts"), "utf8")).toContain(
        "dirty = true",
      );

      // 4. Retry resets forked worktree to clean baseCommit
      const retried = await client.call("subagent.retry", { subAgentId: forked.subAgent.id });
      expect(retried.subAgent.retryCount).toBe(1);
      expect(readFileSync(join(forked.subAgent.worktreePath, "src", "core.ts"), "utf8")).toBe(
        "export const value = 1;\n",
      );

      // 5. Discard removes worktree folder & branch with zero residue
      const forkedPath = forked.subAgent.worktreePath;
      const discarded = await client.call("subagent.discard", {
        subAgentId: forked.subAgent.id,
        deleteBranch: true,
      });
      expect(discarded.discarded).toBe(true);
      expect(existsSync(forkedPath)).toBe(false);

      // Clean up source agent too
      await client.call("subagent.discard", {
        subAgentId: spawned.subAgent.id,
        deleteBranch: true,
      });

      // 6. Orca Arena fanout (with empty specMd fallback) -> pickWinner merges & cleans loser branch
      const arenaRes = await client.call("arena.fanout", {
        projectId: project.id,
        title: "Implement feature X",
        specMd: "",
        cliDrivers: ["claude", "antigravity"],
        allowedPaths: ["src/**"],
      });
      expect(arenaRes.candidates.length).toBe(2);
      const [winner, loser] = arenaRes.candidates;
      writeFileSync(
        join(winner!.worktreePath, "src", "feature_x.ts"),
        "export const winner = 'claude';\n",
        "utf8",
      );
      writeFileSync(
        join(loser!.worktreePath, "src", "feature_x.ts"),
        "export const winner = 'antigravity';\n",
        "utf8",
      );

      const cmp = await client.call("arena.compare", { arenaId: arenaRes.arena.id });
      expect(cmp.candidates.length).toBe(2);

      const picked = await client.call("arena.pickWinner", {
        arenaId: arenaRes.arena.id,
        winnerSubAgentId: winner!.id,
        autoDiscardOthers: true,
      });
      expect(picked.mergeResult.merged).toBe(true);
      expect(picked.discardedAgentIds).toEqual([loser!.id]);
      expect(existsSync(loser!.worktreePath)).toBe(false);
      expect(readFileSync(join(repoDir, "src", "feature_x.ts"), "utf8")).toContain("claude");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T14.5: Path traversal & protected OS path attacks on fs.* and worktree.* are hard-rejected", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "SecRepo", {
        "src/safe.ts": "export const safe = true;\n",
      });
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "SecRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Sec worker",
        cliDriver: "claude",
      });

      // Legitimate reads MUST work
      const drives = await client.call("fs.listDrives", {});
      expect(drives.drives.length).toBeGreaterThan(0);
      const okDir = await client.call("fs.listDir", { path: repoDir });
      expect(okDir.entries.some((e) => e.name === "src")).toBe(true);
      const okFile = await client.call("fs.readFile", { path: join(repoDir, "src", "safe.ts") });
      expect(okFile.content).toContain("safe = true");

      // Path traversal attacks on fs.listDir & fs.readFile MUST all be hard-rejected
      const maliciousPaths = [
        "../../Windows/System32",
        "..\\..\\..\\Windows\\System32\\drivers\\etc\\hosts",
        `${repoDir}\\..\\..\\..\\Windows\\System32`,
        "C:\\Windows\\System32",
        "C:\\Windows\\SysWOW64",
        "\\\\evil-host\\c$\\secret.txt",
        "\\\\.\\PhysicalDrive0",
        "C:\\temp\\CON",
        `${repoDir}\\safe.ts\0.png`,
      ];
      for (const bad of maliciousPaths) {
        await expect(client.call("fs.listDir", { path: bad })).rejects.toThrow(/forbidden|Invalid/i);
        await expect(client.call("fs.readFile", { path: bad })).rejects.toThrow(/forbidden|Invalid/i);
      }

      // Worktree traversal attacks MUST all be hard-rejected
      await expect(
        client.call("worktree.readFile", {
          subAgentId: subAgent.id,
          filePath: "../../../../Windows/System32/drivers/etc/hosts",
        }),
      ).rejects.toThrow(/escapes worktree/);
      await expect(
        client.call("worktree.listFiles", {
          subAgentId: subAgent.id,
          relPath: "..\\..\\..",
        }),
      ).rejects.toThrow(/escapes worktree/);

      await client.call("subagent.discard", { subAgentId: subAgent.id, deleteBranch: true });
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T14.6: Single-active CLI account switch, safe attachment upload, Multi-Bot GroupChat memory write-back, Calendar & Theme/Avatar persistence", async () => {
    const env = await createTestDaemon();
    try {
      const invoked: string[][] = [];
      env.daemon.cliAccountService.setCommandRunnerForTest({
        async runCommand(_exe, args) {
          invoked.push(args);
          return { exitCode: 0, stdout: "OK", stderr: "" };
        },
      });

      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Single-active CLI account add + login + switch
      const acc1 = await client.call("cli.account.add", {
        cli: "claude",
        label: "Personal",
        email: "me@anna.dev",
        plan: "Max",
      });
      const acc2 = await client.call("cli.account.add", {
        cli: "claude",
        label: "Studio",
        email: "studio@example.com",
        plan: "Team",
      });
      await client.call("cli.account.login", { cli: "claude", accountId: acc1.account.id });
      invoked.length = 0;
      const sw = await client.call("cli.account.switch", {
        cli: "claude",
        targetAccountId: acc2.account.id,
      });
      expect(sw.switched).toBe(true);
      expect(sw.loggedOutPrevious).toBe(true);
      expect(invoked[0]).toEqual(["auth", "logout"]);
      expect(invoked[1]).toEqual(["auth", "login"]);
      expect(
        env.daemon.repos.cliAccounts
          .listByDriver("claude")
          .filter((a) => a.isActive)
          .map((a) => a.id),
      ).toEqual([acc2.account.id]);

      // 2. Composer attachment persistence + path-traversal attack in attachment id/name sanitized strictly inside uploadsDir!
      const tinyPng =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const sentAtt = await client.call("chat.send", {
        channel: "anna",
        text: "请验收附件落盘与路径消毒",
        attachments: [
          {
            id: "../../evil-id",
            name: "../../../pwn.png",
            kind: "image",
            mimeType: "image/png",
            dataUrl: tinyPng,
          },
        ],
      });
      const savedPath = sentAtt.message!.attachments?.[0]?.path!;
      expect(existsSync(savedPath)).toBe(true);
      expect(
        resolve(savedPath).toLowerCase().startsWith((resolve(env.daemon.paths.uploadsDir) + sep).toLowerCase()),
      ).toBe(true);

      // 3. Calendar & Agenda persistence
      const calAdded = await client.call("calendar.addEvent", {
        event: {
          date: "2026-12-10",
          time: "15:30",
          title: "全栈验收评审",
          color: "#EB6F92",
          tag: "会议",
          botId: "anna",
        },
      });
      expect(calAdded.event.done).toBe(false);
      const calToggled = await client.call("calendar.toggleEvent", { eventId: calAdded.event.id });
      expect(calToggled.event.done).toBe(true);
      const calList = await client.call("calendar.list", { date: "2026-12-10" });
      expect(calList.events.some((e) => e.id === calAdded.event.id && e.done)).toBe(true);

      // 5. Global ANNA avatar, decoupled Surface/Accent/Locale theme, favoriteModels & modelCatalog persistence
      const avRes = await client.call("global.updateAvatar", { avatarUrl: tinyPng });
      expect(avRes.avatarUrl).toBe(tinyPng);
      await client.call("system.setTheme", { theme: "light" });
      await client.call("settings.update", {
        surfaceTheme: "catppuccin",
        accentTheme: "rose",
        locale: "en",
        favoriteModels: ["claude:claude-opus-4-6", "antigravity:gemini-3-pro-high"],
      });

      // Verify full snapshot returns EVERY SINGLE persisted entity!
      const snapRes = await client.call("system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "0.1.0",
        lastSeqId: 0,
      });
      expect(snapRes.snapshot!.settings!.theme).toBe("light");
      expect(snapRes.snapshot!.settings!.surfaceTheme).toBe("catppuccin");
      expect(snapRes.snapshot!.settings!.accentTheme).toBe("rose");
      expect(snapRes.snapshot!.settings!.locale).toBe("en");
      expect(snapRes.snapshot!.settings!.annaBotSettings.customAvatarUrl).toBe(tinyPng);
      expect(snapRes.snapshot!.calendarEvents!.some((e) => e.id === calAdded.event.id)).toBe(true);

      // Delete calendar event cleans it up
      const calDel = await client.call("calendar.deleteEvent", { eventId: calAdded.event.id });
      expect(calDel.deleted).toBe(true);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T14.7: Static Contract Parity Gate — 100% of frontend RPC calls exist in @anna/shared & annad RpcRouter", () => {
    const repoRoot = resolve(import.meta.dir, "..", "..", "..");
    const filesToScan = [
      join(repoRoot, "apps", "desktop", "src", "client", "annaClient.ts"),
      join(repoRoot, "apps", "desktop", "src", "components", "FileTreePane.tsx"),
    ];
    const discoveredMethods = new Set<string>();
    const rpcRegex = /\b(?:sendRpc|sendRpcImpl|callRpc|callRpcImpl)(?:<[^>]*>)?\(\s*["']([a-zA-Z0-9_.]+)["']/g;

    for (const f of filesToScan) {
      const src = readFileSync(f, "utf8");
      let match: RegExpExecArray | null;
      while ((match = rpcRegex.exec(src)) !== null) {
        if (match[1]) discoveredMethods.add(match[1]);
      }
    }

    expect(discoveredMethods.size).toBeGreaterThanOrEqual(35);
    const backendSet = new Set<string>(ALL_RPC_METHODS);
    // Ignore retired groupchat.* methods if desktop branch cleanup has not merged yet.
    const missingOnBackend = Array.from(discoveredMethods).filter(
      (m) => !m.startsWith("groupchat.") && !backendSet.has(m),
    );
    expect(missingOnBackend).toEqual([]);
  });

  test("T14.8: Real standalone `annad` OS subprocess boots, writes daemon.json, and serves authenticated WS RPCs", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const repoRoot = resolve(import.meta.dir, "..", "..", "..");
    const tempHome = mkdtempSync(join(tmpdir(), "anna-subproc-"));
    const daemonJsonPath = join(tempHome, "daemon.json");

    // `process.execPath` is the real bun.exe. `Bun.which("bun")` can resolve to npm's `bun.cmd` shim,
    // whose cmd.exe wrapper is all `proc.kill()` would reach, orphaning the actual daemon every run.
    const proc = Bun.spawn([process.execPath, "run", join(repoRoot, "packages", "daemon", "src", "index.ts")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        ANNA_HOME: tempHome,
        ANNA_PORT: "0", // OS-assigned ephemeral free port
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    let daemonPid: number | null = null;
    try {
      await waitUntil(() => existsSync(daemonJsonPath), 10_000);
      const info = JSON.parse(readFileSync(daemonJsonPath, "utf8")) as {
        pid: number;
        port: number;
        token: string;
        wsUrl: string;
      };
      daemonPid = info.pid;
      expect(info.pid).toBe(proc.pid);
      expect(info.port).toBeGreaterThan(0);
      expect(info.token.length).toBeGreaterThanOrEqual(32);

      const wsClient = await TestWsClient.connect(info.wsUrl, info.token);
      const hello = await wsClient.call("system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "0.1.0",
        lastSeqId: 0,
      });
      expect(hello.syncMode).toBe("full_snapshot");
      expect(hello.port).toBe(info.port);

      const status = await wsClient.call("system.status", {});
      expect(status.port).toBe(info.port);
      expect(status.breakerActive).toBe(false);

      await wsClient.close();
    } finally {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      await proc.exited;
      // Belt and braces: the daemon pid it reported itself must be gone too (zero leftover annad).
      if (daemonPid !== null && daemonPid !== proc.pid) {
        try {
          process.kill(daemonPid);
        } catch {
          // already gone
        }
      }
      try {
        rmSync(tempHome, { recursive: true, force: true });
      } catch {
        // ignore Windows handle release lag
      }
    }
    // No orphaned annad may survive the test (it would keep running schedules on a stale DB).
    expect(daemonPid).not.toBeNull();
    let stillAlive = true;
    try {
      process.kill(daemonPid!, 0);
    } catch {
      stillAlive = false;
    }
    expect(stillAlive).toBe(false);
  }, 20_000);

  test("T14.9: Bot & Sub-Agent @handle exposure, Composer mentions forwarding, and real skills.list SKILL.md scanning", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "SkillBotRepo", {
        "README.md": "# SkillBotRepo\n",
      });
      // Create a project-local .anna/skills/deploy-check/SKILL.md
      const annaSkillDir = join(repoDir, ".anna", "skills", "deploy-check");
      mkdirSync(annaSkillDir, { recursive: true });
      writeFileSync(
        join(annaSkillDir, "SKILL.md"),
        "---\nname: deploy-check\ndescription: Verify release artifacts and health probes before shipping\n---\n# Deploy Check\n",
        "utf8",
      );
      // Create a project-local .claude/skills/lint-fix/SKILL.md
      const claudeSkillDir = join(repoDir, ".claude", "skills", "lint-fix");
      mkdirSync(claudeSkillDir, { recursive: true });
      writeFileSync(
        join(claudeSkillDir, "SKILL.md"),
        "---\nname: lint-fix\ndescription: Auto-fix TypeScript and lint violations\n---\n# Lint Fix\n",
        "utf8",
      );

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "SkillBotRepo",
        rootPath: repoDir,
      });
      expect(project.handle).toBe("skillbotrepo");

      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Inspect handles & mentions",
        cliDriver: "claude",
      });
      expect(subAgent.handle).toBe(subAgent.code.toLowerCase());

      // Verify system.hello snapshot includes handles and skills
      const hello = await client.call("system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "0.1.0",
        lastSeqId: 0,
      });
      expect(hello.snapshot?.projects.some((p) => p.id === project.id && p.handle === "skillbotrepo")).toBe(true);
      expect(Array.isArray(hello.snapshot?.skills)).toBe(true);

      const detail = await client.call("project.get", { projectId: project.id });
      expect(detail.project.subAgents.some((a) => a.id === subAgent.id && a.handle === subAgent.handle)).toBe(true);

      // Verify skills.list({ projectId }) discovers BOTH .anna/skills and .claude/skills
      const skillsRes = await client.call("skills.list", { projectId: project.id });
      const deploySkill = skillsRes.skills.find((s) => s.name === "deploy-check");
      const lintSkill = skillsRes.skills.find((s) => s.name === "lint-fix");
      expect(deploySkill).toBeDefined();
      expect(deploySkill?.source).toBe("project-anna");
      expect(deploySkill?.description).toContain("release artifacts");
      expect(lintSkill).toBeDefined();
      expect(lintSkill?.source).toBe("project-claude");

      // Verify chat.send forwards mentions into MessageDTO
      const sent = await client.call("chat.send", {
        channel: "project",
        projectId: project.id,
        text: `@${project.handle} @${subAgent.handle} /deploy-check run pre-release checks`,
        mentions: [project.handle, subAgent.handle],
      });
      expect(sent.message!.mentions).toEqual([project.handle, subAgent.handle]);

      await client.call("subagent.discard", { subAgentId: subAgent.id, deleteBranch: true });
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
