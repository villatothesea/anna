import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_RPC_METHODS, NORD_PROJECT_PALETTE } from "@anna/shared";
import { CodexCliDriver } from "../src/harness/codex-driver.ts";
import { OpenCodeCliDriver } from "../src/harness/opencode-driver.ts";
import { AgyCliDriver } from "../src/harness/agy-driver.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T01-T04: Gateway Auth, seq_id Replay, Projects/Logo, Local CLI Supply & 3-Tier Routing", () => {
  test("T01: daemon.json bootstrap, 401/403 security guards, and seq_id delta replay", async () => {
    const env = await createTestDaemon();
    try {
      // Verify all 48+ core and delta RPC methods are registered
      expect(ALL_RPC_METHODS.length).toBeGreaterThanOrEqual(48);

      // Verify discovery file written
      expect(existsSync(env.daemon.paths.daemonJsonPath)).toBe(true);
      const discovery = JSON.parse(readFileSync(env.daemon.paths.daemonJsonPath, "utf8"));
      expect(discovery.port).toBe(env.daemon.gateway.port);
      expect(discovery.token).toBe(env.token);

      // 1. No token -> 401
      const noTokenRes = await fetch(`${env.httpUrl}/ws`);
      expect(noTokenRes.status).toBe(401);

      // 2. Forbidden Origin https://evil.com -> 403
      const evilOriginRes = await fetch(`${env.httpUrl}/ws?token=${env.token}`, {
        headers: { Origin: "https://evil.com" },
      });
      expect(evilOriginRes.status).toBe(403);

      // 3. Authenticated /health -> 200
      const healthRes = await fetch(`${env.httpUrl}/health`, {
        headers: { Authorization: `Bearer ${env.token}` },
      });
      expect(healthRes.status).toBe(200);

      // 4. Initial system.hello({ lastSeqId: 0 }) -> full_snapshot
      const client1 = await TestWsClient.connect(env.wsUrl, env.token);
      const hello1 = await client1.call("system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "1.0.0",
        lastSeqId: 0,
      });
      expect(hello1.syncMode).toBe("full_snapshot");
      expect(hello1.snapshot).toBeDefined();
      expect(typeof hello1.osPlatform).toBe("string");
      expect(typeof hello1.osRelease).toBe("string");
      expect((hello1.osRelease ?? "").length).toBeGreaterThan(0);
      expect(typeof hello1.osArch).toBe("string");
      expect(hello1.snapshot!.globalMemory.length).toBeGreaterThanOrEqual(2);
      // hello answers within HELLO_ACCOUNT_PROBE_BUDGET_MS; the cold CLI account probe may still be
      // broadcasting `cli.accountUpdated` afterwards. Let it settle so the delta count below is exact.
      await env.daemon.cliAccountService.ensureInitialProbed();

      // Receive one baseline live event so client1 has a real non-zero seqId before disconnecting
      await client1.call("memory.addGlobal", {
        category: "preference",
        content: "Baseline live preference",
      });
      const baselineEv = await client1.waitForEvent((ev) => ev.type === "memory.globalUpdated");
      const seqBeforeDisconnect = baselineEv.seqId;
      expect(seqBeforeDisconnect).toBeGreaterThan(0);
      await client1.close();

      // 5. While disconnected, produce exactly 5 persistent state mutations
      for (let i = 1; i <= 5; i++) {
        await env.daemon.rpcRouter.dispatchRaw(
          JSON.stringify({
            jsonrpc: "2.0",
            id: `bg_${i}`,
            method: "memory.addGlobal",
            params: { category: "fact", content: `Offline fact #${i}` },
          }),
          { clientId: "internal", principal: { role: "local_owner", source: "internal" } },
        );
      }

      // 6a. Same seq but no / a foreign daemon instanceId (= daemon restarted since the client last
      //     synced) -> MUST full_snapshot: the journal survives restarts, non-journaled state does not.
      expect(typeof hello1.instanceId).toBe("string");
      expect(hello1.instanceId.length).toBeGreaterThan(0);
      for (const lastInstanceId of [undefined, "previous-daemon-boot"]) {
        const probe = await TestWsClient.connect(env.wsUrl, env.token);
        const h = await probe.call("system.hello", {
          clientName: "anna-desktop-nsh",
          clientVersion: "1.0.0",
          lastSeqId: seqBeforeDisconnect,
          ...(lastInstanceId ? { lastInstanceId } : {}),
        });
        expect(h.syncMode).toBe("full_snapshot");
        expect(h.snapshot).toBeDefined();
        expect(h.instanceId).toBe(hello1.instanceId);
        await probe.close();
      }

      // 6b. Reconnect to the SAME daemon boot with lastSeqId -> delta_replay with exact 5 ordered events
      const client2 = await TestWsClient.connect(env.wsUrl, env.token);
      const hello2 = await client2.call("system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "1.0.0",
        lastSeqId: seqBeforeDisconnect,
        lastInstanceId: hello1.instanceId,
      });
      expect(hello2.syncMode).toBe("delta_replay");
      expect(hello2.osRelease).toBe(hello1.osRelease);
      expect(hello2.osArch).toBe(hello1.osArch);
      expect(hello2.missedEvents?.length).toBe(5);
      for (let i = 1; i < hello2.missedEvents!.length; i++) {
        expect(hello2.missedEvents![i]!.seqId).toBeGreaterThan(
          hello2.missedEvents![i - 1]!.seqId,
        );
      }

      // Check system.status & system.setTheme
      const status = await client2.call("system.status", {});
      expect(status.mcpToolsCount).toBe(42); // Two-tier ANNA direct-control + sub-agent MCP tools (incl. deliverables, scratchpad, anna_list_profiles, anna_forward_message & anna_memory)
      expect(status.osPlatform).toBe(hello1.osPlatform);
      expect(status.osRelease).toBe(hello1.osRelease);
      expect(status.osArch).toBe(hello1.osArch);
      const themeRes = await client2.call("system.setTheme", { theme: "light" });
      expect(themeRes.theme).toBe("light");

      await client2.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T02: project.create Nord color dedup, Logo auto-detection, .git/info/exclude & global memory inheritance", async () => {
    const env = await createTestDaemon();
    try {
      const svgContent = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#88C0D0"/></svg>';
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      const repoA = await createTestGitRepo(env.tempRoot, "AlphaProj", {
        "logo.svg": svgContent,
      });
      const repoB = await createTestGitRepo(env.tempRoot, "BetaProj", {
        "public/icon.png": pngBytes.toString("binary"),
      });

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const resA = await client.call("project.create", {
        name: "AlphaProj",
        rootPath: repoA,
      });
      const resB = await client.call("project.create", {
        name: "BetaProj",
        rootPath: repoB,
      });

      // Distinct official Nord colors
      expect(NORD_PROJECT_PALETTE as readonly string[]).toContain(resA.project.color);
      expect(NORD_PROJECT_PALETTE as readonly string[]).toContain(resB.project.color);
      expect(resA.project.color).not.toBe(resB.project.color);

      // .git/info/exclude contains .worktrees/
      const excludeA = readFileSync(join(repoA, ".git", "info", "exclude"), "utf8");
      expect(excludeA).toContain(".worktrees/");

      // Logo auto-detected & served via authenticated HTTP stream
      expect(resA.project.logoUrl).toBeTruthy();
      expect(resB.project.logoUrl).toBeTruthy();

      const logoResA = await fetch(resA.project.logoUrl!);
      expect(logoResA.status).toBe(200);
      expect(logoResA.headers.get("content-type")).toContain("image/svg+xml");
      expect(await logoResA.text()).toBe(svgContent);

      const logoResB = await fetch(resB.project.logoUrl!);
      expect(logoResB.status).toBe(200);
      expect(logoResB.headers.get("content-type")).toContain("image/png");

      // project_memory v1 inherited global_memory redlines
      const memA = await client.call("memory.getProject", { projectId: resA.project.id });
      expect(memA.version).toBe(1);
      expect(memA.redlines.length).toBeGreaterThanOrEqual(2);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T03: real local CLI supply probe (claude/codex/opencode), stream delta & --resume + protocol parsers", async () => {
    const env = await createTestDaemon({ useFixtures: true });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Real probe against installed Windows CLIs
      const supply = await client.call("cli.list", { forceRefresh: true });
      const claude = supply.drivers.find((d) => d.id === "claude");
      const codex = supply.drivers.find((d) => d.id === "codex");
      const opencode = supply.drivers.find((d) => d.id === "opencode");
      expect(claude?.installed).toBe(true);
      expect(claude?.ready).toBe(true);
      expect(codex?.installed).toBe(true);
      expect(codex?.ready).toBe(true);
      expect(opencode).toBeDefined();
      if (opencode?.installed) {
        expect(typeof opencode.ready).toBe("boolean");
      }

      // 2. chat.send -> streaming chat.delta -> external_sid persisted -> second turn uses --resume
      const receivedSids: Array<string | null | undefined> = [];
      env.daemon.driverFactory.setDriverOverride("claude", {
        id: "claude",
        async runTurn(req) {
          receivedSids.push(req.externalSid);
          const sid = req.externalSid ?? "claude-real-sid-001";
          req.onEvent({ type: "session_id", sessionId: sid });
          req.onEvent({ type: "delta", text: "Hello " });
          req.onEvent({ type: "delta", text: "ANNA" });
          return {
            text: `Hello ANNA (resumed=${Boolean(req.externalSid)})`,
            externalSid: sid,
            costUsd: 0.001,
            exitCode: 0,
            aborted: false,
          };
        },
      });

      const turn1 = await client.call("chat.send", {
        channel: "anna",
        text: "First hello",
      });
      await client.waitForEvent(
        (ev) => ev.type === "chat.delta" && ev.payload.turnId === turn1.turnId,
      );
      await waitUntil(() => env.daemon.repos.settings.get().annaExternalSid === "claude-real-sid-001");

      const turn2 = await client.call("chat.send", {
        channel: "anna",
        text: "Second hello",
      });
      await client.waitForEvent(
        (ev) =>
          ev.type === "chat.message" &&
          ev.payload.message.senderKind === "anna" &&
          ev.payload.message.contentMd.includes("resumed=true"),
      );
      expect(turn2.turnId).toBeTruthy();
      expect(receivedSids[0]).toBeNull();
      expect(receivedSids[1]).toBe("claude-real-sid-001");

      // 3. Protocol stream parser contracts for Codex, OpenCode & Antigravity
      const codexDriver = new CodexCliDriver();
      let parsedCodexSid = "";
      let parsedCodexText = "";
      const noopReq = { rawLogPath: join(env.tempRoot, "parse.jsonl"), onEvent: () => {} };
      codexDriver.parseCodexLine(
        JSON.stringify({ type: "thread.started", thread_id: "thr_123" }),
        noopReq,
        { onSession: (s) => (parsedCodexSid = s), onText: () => {}, onCost: () => {} },
      );
      codexDriver.parseCodexLine(
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Codex OK" } }),
        noopReq,
        { onSession: () => {}, onText: (t) => (parsedCodexText += t), onCost: () => {} },
      );
      expect(parsedCodexSid).toBe("thr_123");
      expect(parsedCodexText).toBe("Codex OK");

      const ocDriver = new OpenCodeCliDriver();
      let ocSid = "";
      let ocText = "";
      ocDriver.parseOpenCodeLine(
        JSON.stringify({ type: "text", sessionID: "ses_oc_9", part: { text: "OpenCode OK" } }),
        noopReq,
        { onSession: (s) => (ocSid = s), onDelta: (t) => (ocText += t), onCost: () => {} },
      );
      expect(ocSid).toBe("ses_oc_9");
      expect(ocText).toBe("OpenCode OK");

      const agyDriver = new AgyCliDriver();
      const agyOut = agyDriver.parseAgyChunk(JSON.stringify({ session_id: "agy_7", delta: "Agy OK" }));
      expect(agyOut.sessionId).toBe("agy_7");
      expect(agyOut.text).toBe("Agy OK");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T04: 3-Tier direct chat routing and ANNA cross-project MCP penetration", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "NexusAPI");
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const { project } = await client.call("project.create", {
        name: "NexusAPI",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Implement auth middleware",
        cliDriver: "claude",
      });

      // Route to ANNA, legacy channel="project" (transparently redirected to anna:global), and sub_agent
      await client.call("chat.send", { channel: "anna", text: "Global status check" });
      await client.call("chat.send", {
        channel: "project",
        projectId: project.id,
        text: "Project context review",
      });
      await client.call("chat.send", {
        channel: "sub_agent",
        subAgentId: subAgent.id,
        text: "Worker direct nudge",
      });

      await waitUntil(() => {
        const annaHist = env.daemon.repos.messages.listHistory({ channel: "anna" }).messages;
        const saHist = env.daemon.repos.messages.listHistory({
          channel: "sub_agent",
          subAgentId: subAgent.id,
        }).messages;
        return (
          annaHist.filter((m) => m.senderKind === "anna").length >= 1 &&
          annaHist.some((m) => m.contentMd.includes("Project context review") && m.projectId === project.id) &&
          saHist.some((m) => m.senderKind === "worker")
        );
      });

      // Test ANNA global MCP direct-control tool `anna_read_project_context` over real HTTP /mcp
      const annaMcpSession = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const mcpRes = await fetch(`${env.httpUrl}/mcp?st=${annaMcpSession.token}`, {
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
            name: "anna_read_project_context",
            arguments: {
              projectId: "NexusAPI",
            },
          },
        }),
      });
      expect(mcpRes.status).toBe(200);
      const mcpBody = (await mcpRes.json()) as { result?: { content?: Array<{ text: string }> } };
      expect(mcpBody.result?.content?.[0]?.text).toContain(project.id);
      expect(mcpBody.result?.content?.[0]?.text).toContain("NexusAPI");

      // Legacy `channel: "project"` never invoked Captain; redirected prompt reached ANNA with project context
      const projMsgs = await client.call("chat.history", {
        channel: "project",
        projectId: project.id,
      });
      expect(projMsgs.messages.some((m) => m.senderKind === "captain")).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });
});
