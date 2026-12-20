import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatAttachmentDTO, MessageDTO } from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";
import { hydrateAttachmentsForClient, hydrateMessageAttachments } from "../src/orchestrator/attachment-helpers.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T46: defaultBusySendMode=steer immediate interruption & attachment snapshot hydration", () => {
  test("T46.1 settings.update(defaultBusySendMode='steer') immediately interrupts busy ANNA & Project Captain turns without explicit deliveryMode", async () => {
    const calls: Array<{ scope: string | undefined; prompt: string; aborted: boolean }> = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        const entry = { scope: req.sessionScopeKey, prompt: req.prompt, aborted: false };
        calls.push(entry);
        const sid = req.externalSid ?? `sid-${calls.length}`;
        req.onEvent({ type: "session_id", sessionId: sid });
        if (req.prompt.includes("[slow]")) {
          // Simulate pre-reply thinking phase (C-140: steerable before reply text delta streams)
          req.onEvent({
            type: "trace",
            item: { id: "t46-think", ts: Date.now(), kind: "thought", title: "Analyzing...", status: "running" },
          });
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) {
              entry.aborted = true;
              resolve();
              return;
            }
            req.signal?.addEventListener(
              "abort",
              () => {
                entry.aborted = true;
                resolve();
              },
              { once: true },
            );
          });
          return { text: "partial-stream", externalSid: sid, costUsd: 0, exitCode: 0, aborted: entry.aborted };
        }
        return { text: `ok: ${req.prompt}`, externalSid: sid, costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1) Persist defaultBusySendMode = "steer" via settings.update
      const upd = await client.call("settings.update", { defaultBusySendMode: "steer" });
      expect(upd.settings.defaultBusySendMode).toBe("steer");
      expect(env.daemon.repos.settings.getFullSettings().defaultBusySendMode).toBe("steer");

      // 2) Global ANNA channel: busy turn + new message WITHOUT deliveryMode → must default to steer & interrupt immediately
      await client.call("chat.send", { channel: "anna", text: "anna work [slow]" });
      await waitUntil(() => calls.length === 1, 5000);

      const startedAt = Date.now();
      const annaSteer = await client.call("chat.send", { channel: "anna", text: "立刻改做B" });
      expect(annaSteer.queued?.mode).toBe("steer");

      await waitUntil(
        () =>
          calls.some((c) => c.scope === "anna:global" && c.prompt === "立刻改做B") &&
          !env.daemon.commandBus.isConversationBusy("anna:global"),
        5000,
      );
      expect(Date.now() - startedAt).toBeLessThan(3000);
      expect(calls[0]!.aborted).toBe(true);

      const annaMsgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 20 }).messages;
      const interruptedAnna = annaMsgs.find((m) => m.senderKind === "anna" && m.contentMd === "partial-stream");
      expect(interruptedAnna?.meta?.interrupted).toBe("steer");
      expect(env.daemon.repos.chatQueue.list("anna:global")).toHaveLength(0);

      // 3) Sub-agent Worker channel: busy turn + new message WITHOUT deliveryMode → must also default to steer & interrupt immediately
      const repoDir = await createTestGitRepo(env.tempRoot, "SteerDefaultProj");
      const { project } = await client.call("project.create", { name: "SteerDefaultProj", rootPath: repoDir });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "worker slow steer test",
        cliDriver: "claude",
        autoStart: false,
      });
      const workerConv = `subagent:${subAgent.id}`;
      const workerScope = `sub_agent:${subAgent.id}`;

      await client.call("chat.send", { channel: "sub_agent", subAgentId: subAgent.id, text: "worker work [slow]" });
      await waitUntil(() => calls.some((c) => c.scope === workerScope), 5000);

      const workerStart = Date.now();
      const workerSteer = await client.call("chat.send", {
        channel: "sub_agent",
        subAgentId: subAgent.id,
        text: "Worker 立刻切方向",
      });
      expect(workerSteer.queued?.mode).toBe("steer");

      await waitUntil(
        () =>
          calls.some((c) => c.scope === workerScope && c.prompt === "Worker 立刻切方向") &&
          !env.daemon.commandBus.isConversationBusy(workerConv),
        5000,
      );
      expect(Date.now() - workerStart).toBeLessThan(3000);
      const firstWorkerCall = calls.find((c) => c.scope === workerScope && c.prompt.includes("[slow]"));
      expect(firstWorkerCall?.aborted).toBe(true);
      expect(env.daemon.repos.chatQueue.list(workerConv)).toHaveLength(0);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T46.2 default tool-safe steer timeout cuts in promptly (~1.5s) on long tools, and stale tool markers are cleared on turn end", async () => {
    const prompts: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        prompts.push(req.prompt);
        if (req.prompt.includes("[hung-tool]")) {
          req.onEvent({
            type: "trace",
            item: {
              id: "hung-tool-default",
              ts: Date.now(),
              kind: "tool",
              title: "Shell: long-running",
              toolName: "shell",
              status: "running",
            },
          });
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) return resolve();
            req.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return { text: "cut-in", externalSid: "s1", costUsd: 0, exitCode: 0, aborted: true };
        }
        if (req.prompt.includes("[leak-tool]")) {
          // Emit a running tool that never emits ok/error before turn returns
          req.onEvent({
            type: "trace",
            item: {
              id: "leaked-tool-1",
              ts: Date.now(),
              kind: "tool",
              title: "Read: file.ts",
              toolName: "read",
              status: "running",
            },
          });
          return { text: "finished-with-leaked-tool", externalSid: "s1", costUsd: 0, exitCode: 0, aborted: false };
        }
        return { text: `ok: ${req.prompt}`, externalSid: "s1", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("settings.update", { defaultBusySendMode: "steer" });

      // 1) Turn with a leaked running tool finishes → activeToolCallsByConv must be cleared
      await client.call("chat.send", { channel: "anna", text: "first [leak-tool]" });
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy("anna:global") && prompts.length === 1, 5000);
      expect(env.daemon.commandBus.hasInProgressTool("anna:global")).toBe(false);

      // 2) Turn with a hung tool + default steer → must NOT wait 10s; default timeout (~1.5s) cuts in promptly
      await client.call("chat.send", { channel: "anna", text: "slow [hung-tool]" });
      await waitUntil(() => env.daemon.commandBus.hasInProgressTool("anna:global"), 5000);

      const t0 = Date.now();
      await client.call("chat.send", { channel: "anna", text: "马上插话" });
      await waitUntil(
        () => prompts.includes("马上插话") && !env.daemon.commandBus.isConversationBusy("anna:global"),
        5000,
      );
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeLessThan(4000);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T46.3 hydrateMessageAttachments strips redundant inline dataUrl when a live upload previewUrl is available", () => {
    const tmp = createTempDir("anna-t46-att-");
    const uploadsDir = join(tmp, "uploads");
    mkdirSync(uploadsDir, { recursive: true });
    const uploadedFile = join(uploadsDir, "shot.png");
    writeFileSync(uploadedFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const externalFile = join(tmp, "external.png");
    writeFileSync(externalFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const bigDataUrl = `data:image/png;base64,${"A".repeat(220 * 1024)}`;
    const tinyDataUrl = `data:image/png;base64,${"B".repeat(1024)}`;
    const urlCtx = { httpUrl: "http://127.0.0.1:4199", authToken: "tok123" };

    const msg: MessageDTO = {
      id: "msg_1",
      seqId: 1,
      channel: "anna",
      projectId: null,
      subAgentId: null,
      meetingId: null,
      senderKind: "human",
      senderName: "YOU",
      subtag: null,
      tone: null,
      contentMd: "screenshot",
      reviewLoc: null,
      decisionId: null,
      meta: null,
      attachments: [
        {
          id: "att-uploaded",
          name: "shot.png",
          kind: "image",
          path: uploadedFile,
          dataUrl: bigDataUrl,
        },
        {
          id: "att-ext-big",
          name: "external.png",
          kind: "image",
          path: externalFile,
          dataUrl: bigDataUrl,
        },
        {
          id: "att-ext-tiny",
          name: "external.png",
          kind: "image",
          path: externalFile,
          dataUrl: tinyDataUrl,
        },
      ] as ChatAttachmentDTO[],
      createdAt: Date.now(),
    };

    const hydrated = hydrateMessageAttachments(msg, uploadsDir, urlCtx);
    const [attUploaded, attExtBig, attExtTiny] = hydrated.attachments!;

    // Uploaded file gets live HTTP previewUrl and drops inline dataUrl completely
    expect(attUploaded!.previewUrl).toContain("/assets/uploads/shot.png?token=tok123");
    expect(attUploaded!.dataUrl).toBeUndefined();

    // External file with >64KB dataUrl drops dataUrl (file exists on disk)
    expect(attExtBig!.dataUrl).toBeUndefined();

    // External file with tiny <=64KB dataUrl and no upload previewUrl keeps dataUrl fallback
    expect(attExtTiny!.dataUrl).toBe(tinyDataUrl);

    // Direct helper check without urlCtx still drops >64KB dataUrl when file exists on disk
    const noCtx = hydrateAttachmentsForClient(
      [{ id: "att-raw", name: "shot.png", kind: "image", path: uploadedFile, dataUrl: bigDataUrl }],
      uploadsDir,
    );
    expect(noCtx![0]!.dataUrl).toBeUndefined();
  });

  test("T46.4 legacy SQLite DB with group_chats & group_chat_messages boots cleanly without DROP or error, preserving ANNA & project chats", async () => {
    const tempHome = createTempDir("anna-t46-legacy-gc-");

    // 1) Boot once to initialize current schema and seed an ANNA message + project
    const d1 = new AnnaDaemon({ annaHome: tempHome, port: 0, startBackgroundTimers: false, writeDiscoveryFile: false });
    const dbPath = d1.paths.dbPath;
    const info1 = await d1.start();
    const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);
    const { project } = await c1.call("project.create", { name: "LegacyKeepProj", botKind: "daily" });
    d1.repos.messages.create({
      seqId: d1.journal.getLatestSeqId() + 1,
      channel: "anna",
      senderKind: "human",
      senderName: "YOU",
      contentMd: "preserved anna history",
    });
    await c1.close();
    await d1.stop();

    // 2) Inject legacy group_chats & group_chat_messages tables and rows directly into anna.db
    const rawDb = new Database(dbPath);
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS group_chats (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        topic TEXT NOT NULL DEFAULT '',
        member_bot_ids_json TEXT NOT NULL DEFAULT '["anna"]',
        status TEXT NOT NULL DEFAULT 'active',
        summary_note TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS group_chat_messages (
        id TEXT PRIMARY KEY,
        group_chat_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
        sender TEXT NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        is_human INTEGER NOT NULL DEFAULT 0,
        attachments_json TEXT,
        created_at INTEGER NOT NULL
      );
      INSERT INTO group_chats (id, name, topic, member_bot_ids_json, status, created_at, updated_at)
      VALUES ('gc_legacy_1', 'Legacy Group', 'Old Topic', '["anna"]', 'active', 1000, 1000);
      INSERT INTO group_chat_messages (id, group_chat_id, sender, role, text, is_human, created_at)
      VALUES ('gcm_legacy_1', 'gc_legacy_1', 'YOU', 'human', 'hello old group', 1, 1000);
    `);
    rawDb.close();

    // 3) Reboot daemon on the legacy DB → must start with zero errors, keep legacy tables untouched,
    //    and preserve ANNA global history + project records
    const d2 = new AnnaDaemon({ annaHome: tempHome, port: 0, startBackgroundTimers: false, writeDiscoveryFile: false });
    const info2 = await d2.start();
    try {
      const c2 = await TestWsClient.connect(info2.wsUrl, info2.token);
      const hello = await c2.call("system.hello", {
        clientName: "t46-legacy",
        clientVersion: "1.0.0",
        lastSeqId: 0,
      });
      expect(hello.snapshot?.recentAnnaMessages?.some((m) => m.contentMd === "preserved anna history")).toBe(true);
      expect(hello.snapshot?.projects?.some((p) => p.id === project.id)).toBe(true);

      // Verify legacy group_chats table was NOT destructively dropped
      const legacyCount = (
        d2.sqlite.db.query("SELECT COUNT(*) AS c FROM group_chats").get() as { c: number }
      ).c;
      expect(legacyCount).toBe(1);
      await c2.close();
    } finally {
      await d2.stop();
    }
  }, 15_000);
});
