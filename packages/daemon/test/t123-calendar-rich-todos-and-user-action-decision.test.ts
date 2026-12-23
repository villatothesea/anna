import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  CALENDAR_NOTES_MD_MAX_LENGTH,
  type CalendarEventDTO,
  type DecisionCardDTO,
} from "@anna/shared";
import { runMigrationsAndSeed } from "../src/db/schema.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { createTempDir, createTestDaemon, TestWsClient } from "./helpers.ts";

async function callMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: Record<string, unknown> }> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text: string }> };
    error?: { message?: string };
  };
  if (body.error) {
    return { isError: true, data: { error: body.error.message ?? "rpc error" } };
  }
  const text = body.result?.content?.[0]?.text ?? "{}";
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { isError: Boolean(body.result?.isError), data };
}

describe("T123: calendar rich notesMd/todos & user_action decision protocol", () => {
  test("T123.1 legacy SQLite upgrade adds calendar notes_md/todos_json & decision kind/action_hint safely, tolerating corrupt todos JSON", () => {
    const dir = createTempDir("anna-t123-mig-");
    const dbPath = join(dir, "legacy.sqlite");
    const rawDb = new Database(dbPath);
    try {
      rawDb.exec(`
        CREATE TABLE calendar_events (
          id TEXT PRIMARY KEY,
          date TEXT NOT NULL,
          time TEXT NOT NULL DEFAULT '09:00',
          title TEXT NOT NULL,
          color TEXT,
          tag TEXT,
          bot_id TEXT,
          done INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          root_path TEXT NOT NULL,
          default_branch TEXT NOT NULL DEFAULT 'main',
          integration_branch TEXT NOT NULL DEFAULT 'main',
          color TEXT NOT NULL DEFAULT '#88C0D0',
          logo_path TEXT,
          orchestrator_cli TEXT NOT NULL DEFAULT 'claude',
          orchestrator_session_id TEXT,
          orchestrator_status TEXT NOT NULL DEFAULT 'idle',
          memory_version INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE decision_cards (
          id TEXT PRIMARY KEY,
          seq_id INTEGER NOT NULL,
          project_id TEXT NOT NULL,
          sub_agent_id TEXT,
          source_kind TEXT NOT NULL,
          category TEXT NOT NULL,
          risk_level TEXT NOT NULL DEFAULT 'medium',
          kicker TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          command_preview TEXT,
          options_json TEXT NOT NULL,
          recommended_option_id TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          chosen_option_id TEXT,
          resolved_from_channel TEXT,
          trust_fingerprint TEXT,
          memory_entry_id TEXT,
          created_at INTEGER NOT NULL,
          resolved_at INTEGER
        );
      `);
      rawDb
        .query(
          "INSERT INTO calendar_events (id, date, title, created_at, updated_at) VALUES ('cal_legacy', '2026-12-20', '旧版日程', 100, 100)",
        )
        .run();
      rawDb
        .query(
          "INSERT INTO projects (id, name, slug, root_path, created_at, updated_at) VALUES ('proj_legacy', 'Legacy', 'legacy', ?, 100, 100)",
        )
        .run(dir);
      rawDb
        .query(
          `INSERT INTO decision_cards
             (id, seq_id, project_id, source_kind, category, kicker, title, description, options_json, created_at)
           VALUES ('DC-01', 1, 'proj_legacy', 'mcp_ask', '架构选择', 'DECISION #DC-01', '旧决策卡', '兼容测试', '[{"id":"a","label":"A","sub":""},{"id":"b","label":"B","sub":""}]', 100)`,
        )
        .run();

      // Run migration twice to verify idempotency
      runMigrationsAndSeed(rawDb);
      runMigrationsAndSeed(rawDb);

      const calCols = (
        rawDb.query("PRAGMA table_info(calendar_events)").all() as Array<{ name: string }>
      ).map((c) => c.name);
      expect(calCols).toEqual(expect.arrayContaining(["notes_md", "todos_json"]));

      const decCols = (
        rawDb.query("PRAGMA table_info(decision_cards)").all() as Array<{ name: string }>
      ).map((c) => c.name);
      expect(decCols).toEqual(expect.arrayContaining(["kind", "action_hint"]));

      // Inject corrupt / partial todos_json rows to verify CalendarRepo fault tolerance
      rawDb
        .query(
          "INSERT INTO calendar_events (id, date, title, todos_json, created_at, updated_at) VALUES ('cal_bad_json', '2026-12-20', '坏JSON', '{not-valid-json', 101, 101)",
        )
        .run();
      rawDb
        .query(
          "INSERT INTO calendar_events (id, date, title, todos_json, created_at, updated_at) VALUES ('cal_non_array', '2026-12-20', '非数组', '{\"foo\":1}', 102, 102)",
        )
        .run();
      rawDb
        .query(
          `INSERT INTO calendar_events (id, date, title, todos_json, created_at, updated_at)
           VALUES ('cal_partial', '2026-12-20', '混合项', '[{"id":"t1","text":"保留项","done":1},{"id":"","text":"丢弃无ID"},{"broken":true}]', 103, 103)`,
        )
        .run();
    } finally {
      rawDb.close();
    }

    const sqlite = new AnnaSqlite(dbPath);
    try {
      const repos = createRepositories(sqlite);
      const legacyEvent = repos.calendar.getById("cal_legacy")!;
      expect(legacyEvent.title).toBe("旧版日程");
      expect(legacyEvent.notesMd).toBeUndefined();
      expect(legacyEvent.todos).toBeUndefined();

      expect(repos.calendar.getById("cal_bad_json")?.todos).toBeUndefined();
      expect(repos.calendar.getById("cal_non_array")?.todos).toBeUndefined();
      expect(repos.calendar.getById("cal_partial")?.todos).toEqual([
        { id: "t1", text: "保留项", done: true },
      ]);

      const legacyDecision = repos.decisions.getById("DC-01")!;
      expect(legacyDecision.kind).toBe("decision");
      expect(legacyDecision.actionHint).toBeUndefined();
      expect(legacyDecision.actionKind).toBe("decision");
    } finally {
      sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("T123.2 calendar.addEvent / updateEvent / list persist notesMd & checkable todos with clear/preserve semantics and 32KB guard", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const md = [
        "## 版本评审议程",
        "",
        "- **主讲人**：VILLA",
        "- 关注指标：`PrivateUsage <= 120MB`",
      ].join("\n");
      const initialTodos = [
        { id: "td_1", text: "核对桌面端内存基线", done: false },
        { id: "td_2", text: "整理移动端 OTA 变更日志", done: true },
      ];

      const added = await client.call("calendar.addEvent", {
        event: {
          date: "2026-12-21",
          time: "14:00",
          title: "架构评审会",
          notesMd: md,
          todos: initialTodos,
        },
      });
      expect(added.event.notesMd).toBe(md);
      expect(added.event.todos).toEqual(initialTodos);

      // Verify persistence via calendar.list (date-filtered and unfiltered)
      const byDate = await client.call("calendar.list", { date: "2026-12-21" });
      const fetched = byDate.events.find((e: CalendarEventDTO) => e.id === added.event.id)!;
      expect(fetched.notesMd).toBe(md);
      expect(fetched.todos).toEqual(initialTodos);

      // Toggle todo item done state and add a third item via patch
      const toggledTodos = [
        { id: "td_1", text: "核对桌面端内存基线", done: true },
        { id: "td_2", text: "整理移动端 OTA 变更日志", done: false },
        { id: "td_3", text: "确认发布窗口", done: false },
      ];
      const updatedTodos = await client.call("calendar.updateEvent", {
        eventId: added.event.id,
        patch: { todos: toggledTodos },
      });
      expect(updatedTodos.event.todos).toEqual(toggledTodos);
      // Untouched notesMd must be preserved
      expect(updatedTodos.event.notesMd).toBe(md);

      // Broadcast calendar.updated carries updated todos + notesMd
      await client.waitForEvent(
        (ev) =>
          ev.type === "calendar.updated" &&
          ev.payload.events.some(
            (e) =>
              e.id === added.event.id &&
              e.todos?.length === 3 &&
              e.todos[0]?.done === true &&
              e.notesMd === md,
          ),
      );

      // Legacy full-event update (omitting notesMd/todos) must NOT clobber them
      const legacyTitleUpdate = await client.call("calendar.updateEvent", {
        eventId: added.event.id,
        event: {
          id: added.event.id,
          date: "2026-12-21",
          time: "15:00",
          title: "架构评审会（改期）",
        },
      });
      expect(legacyTitleUpdate.event.title).toBe("架构评审会（改期）");
      expect(legacyTitleUpdate.event.notesMd).toBe(md);
      expect(legacyTitleUpdate.event.todos).toEqual(toggledTodos);

      // Explicit clearing via empty string / empty array / null
      const cleared = await client.call("calendar.updateEvent", {
        eventId: added.event.id,
        patch: { notesMd: "", todos: [] },
      });
      expect(cleared.event.notesMd).toBeUndefined();
      expect(cleared.event.todos).toBeUndefined();

      // Re-verify from SQLite
      const reloaded = env.daemon.repos.calendar.getById(added.event.id)!;
      expect(reloaded.notesMd).toBeUndefined();
      expect(reloaded.todos).toBeUndefined();

      // Enforce 32KB max length on notesMd at RPC validation boundary
      await expect(
        client.call("calendar.addEvent", {
          date: "2026-12-22",
          title: "超长备注测试",
          notesMd: "a".repeat(CALENDAR_NOTES_MD_MAX_LENGTH + 1),
        }),
      ).rejects.toThrow();
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T123.3 user_action decision full lifecycle via DecisionGate & decision.* RPCs", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const projDir = createTempDir("anna-t123-proj-");
      const project = env.daemon.repos.projects.create({
        name: "RemoteMac",
        slug: "remote-mac",
        rootPath: projDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#88C0D0",
        logoPath: null,
        orchestratorCli: "claude",
      });

      try {
        // 1. Standard decision defaults to kind="decision"
        const stdRes = env.daemon.decisionGate.createCard({
          projectId: project.id,
          sourceKind: "mcp_ask",
          category: "方案选择",
          title: "选择缓存策略",
          description: "LRU vs LFU",
          options: [
            { id: "lru", label: "LRU", sub: "推荐", rec: true },
            { id: "lfu", label: "LFU", sub: "频次优先" },
          ],
        });
        expect(stdRes.card?.kind).toBe("decision");
        expect(stdRes.card?.actionHint).toBeUndefined();

        // 2. user_action card with actionHint auto-populates "我已处理，继续" option
        const uaRes = env.daemon.decisionGate.createCard({
          projectId: project.id,
          sourceKind: "mcp_ask",
          category: "外部阻塞",
          kind: "user_action",
          actionHint: "请唤醒 MacBook 后点击继续",
          title: "远程 MacBook 节点处于休眠状态",
          description: "跨机构建需要连接 MacBook 上的 Xcode，当前心跳无响应。",
          options: [],
        });
        const uaCard = uaRes.card!;
        expect(uaCard.kind).toBe("user_action");
        expect(uaCard.actionHint).toBe("请唤醒 MacBook 后点击继续");
        expect(uaCard.actionKind).toBe("human_action");
        expect(uaCard.kicker).toContain("USER ACTION");
        expect(uaCard.options[0]).toMatchObject({
          id: "continue",
          label: "我已处理，继续",
          rec: true,
        });

        // 3. Query pending via decision.listPending RPC
        const pending = await client.call("decision.listPending", { projectId: project.id });
        const foundUa = pending.cards.find((c: DecisionCardDTO) => c.id === uaCard.id)!;
        expect(foundUa.kind).toBe("user_action");
        expect(foundUa.actionHint).toBe("请唤醒 MacBook 后点击继续");

        // 4. Resolve via decision.resolve RPC
        const resolved = await client.call("decision.resolve", {
          decisionId: uaCard.id,
          optionId: "continue",
          resolvedFromChannel: "anna",
        });
        expect(resolved.status).toBe("resolved");
        expect(resolved.card.status).toBe("resolved");
        expect(resolved.card.kind).toBe("user_action");
        expect(resolved.card.actionHint).toBe("请唤醒 MacBook 后点击继续");
        expect(resolved.card.chosenOptionId).toBe("continue");

        // 5. Card is no longer pending
        const afterPending = await client.call("decision.listPending", { projectId: project.id });
        expect(afterPending.cards.some((c: DecisionCardDTO) => c.id === uaCard.id)).toBe(false);
      } finally {
        rmSync(projDir, { recursive: true, force: true });
      }
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T123.4 MCP anna_ask_decision (ANNA global & Worker) suspends on kind='user_action' and resumes via resolveDecision", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    const projDir = createTempDir("anna-t123-mcp-");
    try {
      const project = env.daemon.repos.projects.create({
        name: "AuthFlow",
        slug: "auth-flow",
        rootPath: projDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#A3BE8C",
        logoPath: null,
        orchestratorCli: "claude",
      });

      // --- Part A: ANNA global MCP anna_ask_decision(kind="user_action", actionHint) ---
      const annaMcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const annaCallPromise = callMcpTool(env.httpUrl, annaMcp.token, "anna_ask_decision", {
        projectId: project.id,
        category: "远程节点离线",
        kind: "user_action",
        actionHint: "请唤醒 MacBook 后点击继续",
        title: "等待唤醒远程构建机",
        description: "MacBook 当前离线，无法拉起 iOS 打包任务。",
      });

      const createdEv = await client.waitForEvent(
        (ev) => ev.type === "decision.created" && ev.payload.card.kind === "user_action",
      );
      const cardA = createdEv.type === "decision.created" ? createdEv.payload.card : null;
      expect(cardA).not.toBeNull();
      expect(cardA!.kind).toBe("user_action");
      expect(cardA!.actionHint).toBe("请唤醒 MacBook 后点击继续");
      expect(cardA!.options[0]?.id).toBe("continue");
      expect(cardA!.options[0]?.label).toBe("我已处理，继续");

      // User clicks "我已处理，继续" -> resolveDecision unblocks MCP call
      await client.call("decision.resolve", {
        decisionId: cardA!.id,
        optionId: "continue",
        resolvedFromChannel: "anna",
      });

      const annaRes = await annaCallPromise;
      expect(annaRes.isError).toBe(false);
      expect(annaRes.data).toMatchObject({
        decisionId: cardA!.id,
        chosenOptionId: "continue",
        chosenLabel: "我已处理，继续",
      });

      // --- Part B: Sub-Agent Worker MCP anna_ask_decision(kind="user_action", actionHint) ---
      const worker = env.daemon.repos.subAgents.create({
        projectId: project.id,
        code: "W1",
        taskTitle: "AuthWorker",
        taskSpecMd: "完成手动授权验证",
        baseCommit: "0000000",
        cliDriver: "claude",
        isolationMode: "direct",
        branch: "wt/auth-worker",
        worktreePath: projDir,
        allowedPaths: ["**"],
        portOffset: 0,
        rawLogPath: join(projDir, "worker.jsonl"),
      });
      env.daemon.repos.subAgents.update(worker.id, { status: "running" });
      const workerMcp = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: project.id,
        subAgentId: worker.id,
      });

      const workerCallPromise = callMcpTool(env.httpUrl, workerMcp.token, "anna_ask_decision", {
        category: "手动授权",
        kind: "user_action",
        actionHint: "请在浏览器完成二次验证后点击继续",
        title: "需要人工完成二次验证",
        description: "发布平台弹出 2FA 验证码，Worker 无法自动通过。",
      });

      const createdWorkerEv = await client.waitForEvent(
        (ev) =>
          ev.type === "decision.created" &&
          ev.payload.card.subAgentId === worker.id &&
          ev.payload.card.kind === "user_action",
      );
      const cardB = createdWorkerEv.type === "decision.created" ? createdWorkerEv.payload.card : null;
      expect(cardB).not.toBeNull();
      expect(cardB!.kind).toBe("user_action");
      expect(cardB!.actionHint).toBe("请在浏览器完成二次验证后点击继续");
      expect(env.daemon.repos.subAgents.getById(worker.id)?.status).toBe("waiting");

      await client.call("decision.resolve", {
        decisionId: cardB!.id,
        optionId: "continue",
        resolvedFromChannel: "sub_agent",
      });

      const workerRes = await workerCallPromise;
      expect(workerRes.isError).toBe(false);
      expect(workerRes.data).toMatchObject({
        decisionId: cardB!.id,
        chosenOptionId: "continue",
        chosenLabel: "我已处理，继续",
      });
      expect(env.daemon.repos.subAgents.getById(worker.id)?.status).toBe("running");
    } finally {
      client.close();
      await env.cleanup();
      rmSync(projDir, { recursive: true, force: true });
    }
  });
});
