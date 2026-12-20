import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { BookmarkItem, SystemHelloResult, WorkspaceSnapshotDTO } from "@anna/shared";
import { runMigrationsAndSeed } from "../src/db/schema.ts";
import {
  MOBILE_SNAPSHOT_TARGET_BYTES,
  shouldSlimHelloSnapshot,
  slimWorkspaceSnapshotForMobile,
  snapshotByteSize,
} from "../src/remote/mobile-snapshot.ts";
import { createTempDir, createTestDaemon, TestWsClient } from "./helpers.ts";

async function callAnnaMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: Record<string, unknown> }> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = (await res.json()) as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
  const text = body.result?.content?.[0]?.text ?? "{}";
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { isError: Boolean(body.result?.isError), data };
}

describe("T69: cross-day calendar, calendar bookmarks & slim mobile system.hello", () => {
  test("T69.1 legacy calendar_events gains end_date / end_time / all_day without losing rows", () => {
    const dir = createTempDir("anna-t69-mig-");
    const db = new Database(join(dir, "legacy.sqlite"));
    try {
      db.exec(`CREATE TABLE calendar_events (
        id TEXT PRIMARY KEY, date TEXT NOT NULL, time TEXT NOT NULL DEFAULT '09:00', title TEXT NOT NULL,
        color TEXT, tag TEXT, bot_id TEXT, done INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
      db.query("INSERT INTO calendar_events (id, date, title, created_at, updated_at) VALUES ('c1', '2026-12-01', 'old', 1, 1)").run();
      runMigrationsAndSeed(db);
      runMigrationsAndSeed(db); // idempotent
      const cols = (db.query("PRAGMA table_info(calendar_events)").all() as Array<{ name: string }>).map((c) => c.name);
      expect(cols).toEqual(expect.arrayContaining(["end_date", "end_time", "all_day"]));
      const row = db.query("SELECT * FROM calendar_events WHERE id = 'c1'").get() as Record<string, unknown>;
      expect(row.title).toBe("old");
      expect(row.end_date).toBeNull();
      expect(row.all_day).toBe(0);
      expect(db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bookmarks'").get()).not.toBeNull();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("T69.2 calendar.addEvent / updateEvent support cross-day + all-day and broadcast", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const added = await client.call("calendar.addEvent", {
        event: { date: "2026-12-20", time: "10:00", title: "出差", endDate: "2026-12-22", endTime: "18:00" },
      });
      expect(added.event).toMatchObject({ endDate: "2026-12-22", endTime: "18:00", allDay: false });
      // Cross-day events show up on every covered day.
      for (const day of ["2026-12-20", "2026-12-21", "2026-12-22"]) {
        const listed = await client.call("calendar.list", { date: day });
        expect(listed.events.map((e) => e.id)).toContain(added.event.id);
      }
      expect((await client.call("calendar.list", { date: "2026-12-23" })).events).toHaveLength(0);

      const updated = await client.call("calendar.updateEvent", {
        eventId: added.event.id,
        title: "出差（改）",
        allDay: true,
        endTime: null,
      });
      expect(updated.event).toMatchObject({ title: "出差（改）", allDay: true, endDate: "2026-12-22", time: "10:00" });
      expect(updated.event.endTime).toBeUndefined();

      // `{ eventId, patch }` form + inverted range collapses to a same-day event.
      const patched = await client.call("calendar.updateEvent", {
        eventId: added.event.id,
        patch: { endDate: "2026-12-01" },
      });
      expect(patched.event.endDate).toBeUndefined();

      await client.waitForEvent(
        (ev) => ev.type === "calendar.updated" && ev.payload.events.some((e) => e.title === "出差（改）"),
      );
      await expect(client.call("calendar.updateEvent", { eventId: "cal_missing", title: "x" })).rejects.toThrow(
        /not found/i,
      );
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T69.3 bookmark.* RPC CRUD broadcasts bookmark.updated", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const a = await client.call("bookmark.add", {
        title: "Durable Objects limits",
        category: "infra",
        url: "https://developers.cloudflare.com/durable-objects/platform/limits/",
        summary: "1 MiB per WS frame",
        tags: ["cf", " cf ", "relay"],
      });
      expect(a.bookmark).toMatchObject({ category: "infra", tags: ["cf", "relay"], summary: "1 MiB per WS frame" });
      const b = await client.call("bookmark.add", { bookmark: { title: "随手记", summary: "" } });
      expect(b.bookmark.category).toBe("未分类");
      expect(b.bookmark.url).toBeUndefined();

      const listed = await client.call("bookmark.list", {});
      expect(listed.bookmarks.map((x: BookmarkItem) => x.id)).toEqual([b.bookmark.id, a.bookmark.id]);
      expect((await client.call("bookmark.list", { category: "infra" })).bookmarks).toHaveLength(1);

      const upd = await client.call("bookmark.update", { bookmarkId: a.bookmark.id, url: null, tags: null, author: "CF" });
      expect(upd.bookmark.url).toBeUndefined();
      expect(upd.bookmark.tags).toBeUndefined();
      expect(upd.bookmark.author).toBe("CF");
      const upd2 = await client.call("bookmark.update", { bookmarkId: a.bookmark.id, patch: { title: "DO limits" } });
      expect(upd2.bookmark.title).toBe("DO limits");
      expect(upd2.bookmark.author).toBe("CF");

      const del = await client.call("bookmark.delete", { bookmarkId: b.bookmark.id });
      expect(del.bookmarks).toHaveLength(1);
      await expect(client.call("bookmark.delete", { bookmarkId: b.bookmark.id })).rejects.toThrow(/not found/i);

      const ev = await client.waitForEvent(
        (e) => e.type === "bookmark.updated" && e.payload.bookmarks.length === 1 && e.payload.bookmarks[0]!.title === "DO limits",
      );
      expect(ev.type).toBe("bookmark.updated");
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T69.3b desktop calendar 2.0 payload contract (`{ eventId, patch, event }`, `{ bookmark, ...flat }`)", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    // The desktop store sends untyped params via `callRpc`; mirror that here.
    const rpc = (method: string, params: Record<string, unknown>) =>
      (client.call as (m: string, p: unknown) => Promise<Record<string, any>>)(method, params);
    try {
      // addEvent: `{ event: ev }` with the all-day display time and a client-generated id.
      const ev = {
        id: "cal_fe_1",
        date: "2026-12-01",
        time: "全天",
        title: "年假",
        color: "#4A90E2",
        done: false,
        endDate: "2026-12-03",
        allDay: true,
      };
      const added = await rpc("calendar.addEvent", { event: ev });
      expect(added.event).toMatchObject({ id: "cal_fe_1", endDate: "2026-12-03", allDay: true, time: "全天" });

      // updateEvent: FE drops cleared ext fields from the merged event → backend must CLEAR them.
      const { endDate: _cleared, allDay: _off, ...merged } = { ...ev, title: "年假（缩短）", time: "10:00", endTime: "12:00" };
      const upd = await rpc("calendar.updateEvent", {
        eventId: "cal_fe_1",
        patch: { ...merged, id: undefined },
        event: merged,
      });
      expect(upd.event).toMatchObject({ title: "年假（缩短）", time: "10:00", endTime: "12:00", allDay: false });
      expect(upd.event.endDate).toBeUndefined();
      // Partial `{ eventId, patch }` keeps fields it does not mention; toggling `allDay: true` drops `endTime`.
      const partialAllDay = await rpc("calendar.updateEvent", { eventId: "cal_fe_1", patch: { allDay: true } });
      expect(partialAllDay.event.allDay).toBe(true);
      expect(partialAllDay.event.endTime).toBeUndefined();
      expect(partialAllDay.event.title).toBe("年假（缩短）");
      const partialBack = await rpc("calendar.updateEvent", { eventId: "cal_fe_1", patch: { allDay: false, endTime: "13:00" } });
      expect(partialBack.event).toMatchObject({ allDay: false, endTime: "13:00" });
      const partial = await rpc("calendar.updateEvent", { eventId: "cal_fe_1", patch: { endTime: "" } });
      expect(partial.event.endTime).toBeUndefined();
      expect(partial.event.title).toBe("年假（缩短）");
      // Id alias via `event.id` only.
      const viaEvent = await rpc("calendar.updateEvent", { event: { ...merged, done: true } });
      expect(viaEvent.event.done).toBe(true);

      // bookmark.add `{ bookmark: item, ...item }` keeps the client id and createdAt (offline upload order).
      const item = {
        id: "bm_fe_1",
        title: "Bun SQLite",
        category: "工具",
        summary: "",
        url: "https://bun.sh/docs/api/sqlite",
        tags: ["bun"],
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      };
      const a = await rpc("bookmark.add", { bookmark: item, ...item });
      expect(a.bookmark).toMatchObject({ id: "bm_fe_1", createdAt: 1_700_000_000_000, category: "工具" });
      expect(a.bookmarks).toHaveLength(1);
      // Re-uploading the same id is idempotent (no duplicate).
      expect((await rpc("bookmark.add", { bookmark: item })).bookmarks).toHaveLength(1);
      const flat = await rpc("bookmark.add", { title: "flat only" });
      expect(flat.bookmark.category).toBe("未分类");

      // bookmark.update `{ id, bookmarkId, patch, bookmark: next }`: cleared url / tags are absent from `next`.
      const { url: _u, ...next } = { ...item, title: "Bun SQLite API", updatedAt: Date.now() };
      const u = await rpc("bookmark.update", { id: "bm_fe_1", bookmarkId: "bm_fe_1", patch: { url: "", title: "Bun SQLite API" }, bookmark: next });
      expect(u.bookmark.title).toBe("Bun SQLite API");
      expect(u.bookmark.url).toBeUndefined();
      expect(u.bookmark.tags).toEqual(["bun"]);
      expect(u.bookmarks).toHaveLength(2);
      // Clearing tags via BookmarkPanel edit (patch.tags = [], next omits `tags`).
      const { tags: _t, ...nextNoTags } = next;
      const uClearTags = await rpc("bookmark.update", {
        id: "bm_fe_1",
        bookmarkId: "bm_fe_1",
        patch: { tags: [], author: "" },
        bookmark: nextNoTags,
      });
      expect(uClearTags.bookmark.tags).toBeUndefined();
      expect(uClearTags.bookmark.author).toBeUndefined();
      // Wrapper-only and flat-with-`id` forms.
      expect((await rpc("bookmark.update", { bookmark: { ...next, summary: "wrapped" } })).bookmark.summary).toBe("wrapped");
      expect((await rpc("bookmark.update", { id: "bm_fe_1", author: "oven" })).bookmark.author).toBe("oven");
      await expect(rpc("bookmark.update", { title: "no id" })).rejects.toThrow(/Invalid params/);

      // bookmark.delete `{ id, bookmarkId }` / `{ bookmark: { id } }`.
      const d1 = await rpc("bookmark.delete", { id: "bm_fe_1", bookmarkId: "bm_fe_1" });
      expect(d1).toMatchObject({ deleted: true, bookmarkId: "bm_fe_1" });
      const d2 = await rpc("bookmark.delete", { bookmark: { id: flat.bookmark.id } });
      expect(d2.bookmarks).toHaveLength(0);
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T69.4 anna_manage_bookmarks MCP tool reads/writes the calendar bookmarks", async () => {
    const env = await createTestDaemon();
    try {
      const mcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const added = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_bookmarks", {
        action: "add",
        title: "MCP spec",
        category: "docs",
        tags: ["mcp"],
      });
      expect(added.isError).toBe(false);
      const id = (added.data.bookmark as BookmarkItem).id;
      expect(env.daemon.repos.bookmarks.getById(id)?.title).toBe("MCP spec");

      const upd = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_bookmarks", {
        action: "update",
        bookmarkId: id,
        summary: "Streamable HTTP",
      });
      expect((upd.data.bookmark as BookmarkItem).summary).toBe("Streamable HTTP");

      const listed = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_bookmarks", { action: "list" });
      expect((listed.data.bookmarks as BookmarkItem[]).map((b) => b.id)).toEqual([id]);

      const missingId = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_bookmarks", { action: "delete" });
      expect(missingId.isError).toBe(true);
      const del = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_bookmarks", {
        action: "delete",
        bookmarkId: id,
      });
      expect(del.data).toMatchObject({ deleted: true, bookmarkId: id });
      expect(env.daemon.repos.bookmarks.list()).toHaveLength(0);
    } finally {
      await env.cleanup();
    }
  });

  test("T69.5 slim snapshot drops archived Workers, big markdown, unused sections and traces", () => {
    const worker = (id: string, archivedAt: number | null) => ({
      id,
      archivedAt,
      taskSpecMd: "x".repeat(50_000),
      handoffSummaryMd: "y".repeat(20_000),
      checklist: [],
    });
    const full = {
      systemState: {},
      cliSupply: [],
      globalMemory: [{ id: "m1", content: "z".repeat(10_000) }],
      botGroups: [],
      projects: [{ id: "p1", subAgents: [worker("w1", null), worker("w2", Date.now())] }],
      pendingDecisions: [],
      recentAnnaMessages: [
        { id: "a1", contentMd: "hi", meta: { trace: [{ detail: "t".repeat(30_000) }], kind: "reply" } },
        { id: "a2", contentMd: "plain", meta: null },
      ],
      projectRecentMessages: { p1: [{ id: "pm", contentMd: "q".repeat(30_000) }] },
      calendarEvents: [{ id: "c" }],
      skills: [{ id: "s" }],
    } as unknown as WorkspaceSnapshotDTO;

    const slim = slimWorkspaceSnapshotForMobile(full);
    expect(slim.snapshotProfile).toBe("mobile");
    expect(slim.projects[0]!.subAgents.map((a) => a.id)).toEqual(["w1"]);
    expect(slim.projects[0]!.subAgents[0]!.taskSpecMd).toBe("");
    expect(slim.projects[0]!.subAgents[0]!.handoffSummaryMd).toBeNull();
    expect(slim.globalMemory).toEqual([]);
    expect("projectRecentMessages" in slim).toBe(false);
    expect("calendarEvents" in slim).toBe(false);
    expect("skills" in slim).toBe(false);
    expect(slim.recentAnnaMessages[0]!.meta).toEqual({ kind: "reply" });
    expect(slim.recentAnnaMessages[1]!.meta).toBeNull();
    expect(snapshotByteSize(slim)).toBeLessThan(MOBILE_SNAPSHOT_TARGET_BYTES);
    // Source snapshot is not mutated (desktop clients share the builder).
    expect(full.projects[0]!.subAgents).toHaveLength(2);

    // Overflow guard: huge ANNA history is trimmed to the newest messages with clipped bodies.
    const huge = {
      ...full,
      recentAnnaMessages: Array.from({ length: 50 }, (_, i) => ({ id: `m${i}`, contentMd: "w".repeat(20_000), meta: null })),
    } as unknown as WorkspaceSnapshotDTO;
    const trimmed = slimWorkspaceSnapshotForMobile(huge);
    expect(trimmed.recentAnnaMessages).toHaveLength(20);
    expect(trimmed.recentAnnaMessages.at(-1)!.id).toBe("m49");
    expect(snapshotByteSize(trimmed)).toBeLessThan(MOBILE_SNAPSHOT_TARGET_BYTES);

    expect(shouldSlimHelloSnapshot({ clientName: "anna-mobile-app", clientId: "ws_1" })).toBe(true);
    expect(shouldSlimHelloSnapshot({ clientName: "anna-desktop-nsh", clientId: "relay:abc" })).toBe(true);
    expect(shouldSlimHelloSnapshot({ clientName: "anna-desktop-nsh", clientId: "ws_1" })).toBe(false);
  });

  test("T69.6 system.hello: desktop gets the full snapshot, mobile app / relay get the slim one", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      await client.call("calendar.addEvent", { date: "2026-12-14", title: "today" });
      const desktop = await client.call("system.hello", { clientName: "anna-desktop-nsh" });
      expect(desktop.snapshot?.snapshotProfile).toBeUndefined();
      expect(desktop.snapshot?.calendarEvents).toHaveLength(1);

      const mobile = await client.call("system.hello", { clientName: "anna-mobile-app" });
      expect(mobile.syncMode).toBe("full_snapshot");
      expect(mobile.snapshot?.snapshotProfile).toBe("mobile");
      expect(mobile.snapshot?.calendarEvents).toBeUndefined();
      expect(mobile.snapshot?.globalMemory).toEqual([]);

      const relayRes = await env.daemon.rpcRouter.dispatchRaw(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "system.hello", params: { clientName: "anna-desktop-nsh" } }),
        { clientId: "relay:session-1", principal: { role: "remote_admin", source: "relay" } },
      );
      expect("result" in relayRes).toBe(true);
      const relayHello = (relayRes as { result: SystemHelloResult }).result;
      expect(relayHello.snapshot?.snapshotProfile).toBe("mobile");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 60_000);
});
