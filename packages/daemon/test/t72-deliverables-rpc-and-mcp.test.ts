import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  inferDeliverableKind,
  type DeliverableDTO,
  type SystemHelloResult,
} from "@anna/shared";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

async function callAnnaMcpTool(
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
  };
  const text = body.result?.content?.[0]?.text ?? "{}";
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { isError: Boolean(body.result?.isError), data };
}

describe("T72: Briefing Deliverables persistence, RPC API, real-time events & anna_manage_deliverables MCP", () => {
  test("T72.1 inferDeliverableKind detects image/doc/web/exe/archive/folder/other accurately", () => {
    expect(inferDeliverableKind("E:\\out\\poster.png")).toBe("image");
    expect(inferDeliverableKind("E:\\out\\logo.svg")).toBe("image");
    expect(inferDeliverableKind("E:\\out\\spec.pdf")).toBe("doc");
    expect(inferDeliverableKind("E:\\out\\README.md")).toBe("doc");
    expect(inferDeliverableKind("https://preview.example.com/app")).toBe("web");
    expect(inferDeliverableKind("http://127.0.0.1:4173/index.html")).toBe("web");
    expect(inferDeliverableKind("E:\\out\\demo.html")).toBe("web");
    expect(inferDeliverableKind("E:\\out\\ANNA-Setup.exe")).toBe("exe");
    expect(inferDeliverableKind("E:\\out\\ANNA-Mobile.apk")).toBe("exe");
    expect(inferDeliverableKind("E:\\out\\portable.zip")).toBe("archive");
    expect(inferDeliverableKind("E:\\out\\dist\\")).toBe("folder");
    expect(inferDeliverableKind("E:\\out\\dist", true)).toBe("folder");
    expect(inferDeliverableKind("E:\\out\\artifact.bin")).toBe("other");
  });

  test("T72.2 deliverables.* RPC lifecycle: create, path dedupe & reactivate, markViewed, archive/unarchive, archiveAll, delete (keeps disk file) & live WS events", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = join(env.tempRoot, "demo-proj");
      const outDir = join(env.tempRoot, "dist-folder");
      mkdirSync(repoDir, { recursive: true });
      mkdirSync(outDir, { recursive: true });
      const imgFile = join(env.tempRoot, "mockup.png");
      const exeFile = join(env.tempRoot, "ANNA-Portable.exe");
      writeFileSync(imgFile, "fake-png");
      writeFileSync(exeFile, "fake-exe");

      const projRes = await client.call("project.create", {
        name: "Alpha App",
        rootPath: repoDir,
      });
      const projectId = projRes.project.id;

      // 1. Create deliverables with auto-inferred kind + auto-resolved projectName + real-time deliverable.created
      const c1 = await client.call("deliverables.create", {
        title: "首屏视觉稿",
        summary: "桌面端浅/深色主题完整切图",
        path: imgFile,
        projectId,
        workerCode: "FE-WORKER",
      });
      expect(c1.created).toBe(true);
      expect(c1.deliverable.id.startsWith("deliv_")).toBe(true);
      expect(c1.deliverable.kind).toBe("image");
      expect(c1.deliverable.status).toBe("pending");
      expect(c1.deliverable.projectName).toBe("Alpha App");
      expect(c1.deliverable.workerCode).toBe("FE-WORKER");
      expect(c1.deliverable.viewedAt).toBeNull();
      expect(c1.deliverable.archivedAt).toBeNull();

      await client.waitForEvent(
        (ev) =>
          ev.type === "deliverable.created" &&
          (ev.payload as { deliverable?: DeliverableDTO }).deliverable?.id === c1.deliverable.id,
      );

      // Local directory without trailing slash should auto-probe to kind === "folder"
      const c2 = await client.call("deliverables.create", {
        title: "构建产物目录",
        path: outDir,
      });
      expect(c2.created).toBe(true);
      expect(c2.deliverable.kind).toBe("folder");

      const c3 = await client.call("deliverables.create", {
        title: "Windows 安装包",
        path: exeFile,
        projectId,
      });
      expect(c3.deliverable.kind).toBe("exe");

      // C-078: Relative path under a project resolves to canonical absolute path under project.rootPath
      const designDir = join(repoDir, "docs", "design");
      mkdirSync(designDir, { recursive: true });
      const relSpecFile = join(designDir, "2026-12-18-anna-anatomy-website-spec.md");
      writeFileSync(relSpecFile, "# Spec\n", "utf8");
      const cRel = await client.call("deliverables.create", {
        title: "Anatomy 设计规格",
        path: "docs/design/2026-12-18-anna-anatomy-website-spec.md",
        projectId,
      });
      expect(cRel.created).toBe(true);
      expect(cRel.deliverable.kind).toBe("doc");
      expect(cRel.deliverable.path.replace(/\//g, "\\").toLowerCase()).toBe(
        relSpecFile.replace(/\//g, "\\").toLowerCase(),
      );
      await client.call("deliverables.delete", { id: cRel.deliverable.id });

      // 2. markViewed sets viewedAt without auto-archiving
      const viewed = await client.call("deliverables.markViewed", { id: c1.deliverable.id });
      expect(viewed.deliverable.status).toBe("pending");
      expect(typeof viewed.deliverable.viewedAt).toBe("number");
      await client.waitForEvent(
        (ev) =>
          ev.type === "deliverable.updated" &&
          (ev.payload as { deliverable?: DeliverableDTO }).deliverable?.id === c1.deliverable.id &&
          (ev.payload as { deliverable?: DeliverableDTO }).deliverable?.viewedAt !== null,
      );

      // 3. archive & list filters (pending / archived / all / projectId)
      const archived = await client.call("deliverables.archive", { id: c1.deliverable.id });
      expect(archived.deliverable.status).toBe("archived");
      expect(typeof archived.deliverable.archivedAt).toBe("number");

      const pendingList = await client.call("deliverables.list", { status: "pending" });
      expect(pendingList.deliverables.map((d) => d.id)).not.toContain(c1.deliverable.id);
      expect(pendingList.deliverables.length).toBe(2);

      const archivedList = await client.call("deliverables.list", { status: "archived" });
      expect(archivedList.deliverables.map((d) => d.id)).toEqual([c1.deliverable.id]);

      const scopedList = await client.call("deliverables.list", { status: "all", projectId });
      expect(scopedList.deliverables.map((d) => d.id).sort()).toEqual(
        [c1.deliverable.id, c3.deliverable.id].sort(),
      );

      // 4. Same-path create deduplicates in-place and reactivates archived -> pending
      const reactivated = await client.call("deliverables.create", {
        title: "首屏视觉稿 v2",
        summary: "已修复对比度细节",
        path: imgFile.replace(/\\/g, "/"), // cross-slash path dedupe check
        projectId,
      });
      expect(reactivated.created).toBe(false);
      expect(reactivated.deliverable.id).toBe(c1.deliverable.id);
      expect(reactivated.deliverable.title).toBe("首屏视觉稿 v2");
      expect(reactivated.deliverable.summary).toBe("已修复对比度细节");
      expect(reactivated.deliverable.status).toBe("pending");
      expect(reactivated.deliverable.archivedAt).toBeNull();
      expect(reactivated.deliverable.viewedAt).toBeNull();
      expect((await client.call("deliverables.list", { status: "all" })).deliverables).toHaveLength(3);

      // 5. archiveAll (project-scoped) + unarchive
      const bulk = await client.call("deliverables.archiveAll", { projectId });
      expect(bulk.archivedCount).toBe(2);
      expect(bulk.deliverables.every((d) => d.status === "archived")).toBe(true);
      await client.waitForEvent(
        (ev) =>
          ev.type === "deliverable.updated" &&
          Array.isArray((ev.payload as { deliverables?: DeliverableDTO[] }).deliverables),
      );

      const stillPending = await client.call("deliverables.list", { status: "pending" });
      expect(stillPending.deliverables.map((d) => d.id)).toEqual([c2.deliverable.id]);

      const restored = await client.call("deliverables.unarchive", { id: c3.deliverable.id });
      expect(restored.deliverable.status).toBe("pending");
      expect(restored.deliverable.archivedAt).toBeNull();

      // 6. system.hello snapshot includes persisted deliverables
      const hello = (await client.call("system.hello", {
        clientName: "deliverable-snapshot-check",
        clientVersion: "1.0.0",
      })) as SystemHelloResult;
      expect(hello.snapshot?.deliverables?.length).toBe(3);

      // 7. delete removes ONLY the SQLite record, NEVER deletes the disk file
      const del = await client.call("deliverables.delete", { id: c1.deliverable.id });
      expect(del).toEqual({ deleted: true, deliverableId: c1.deliverable.id });
      expect(existsSync(imgFile)).toBe(true);
      await client.waitForEvent(
        (ev) =>
          ev.type === "deliverable.deleted" &&
          (ev.payload as { deliverableId?: string }).deliverableId === c1.deliverable.id,
      );
      expect((await client.call("deliverables.list", { status: "all" })).deliverables).toHaveLength(2);
    } finally {
      await client.close();
      await env.cleanup();
    }
    },
    20_000,
  );

  test(
    "T72.3 anna_manage_deliverables MCP tool publishes, lists, archives, unarchives, deletes & broadcasts live", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const mcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });

      // Publish a web deliverable via MCP
      const pub = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_deliverables", {
        action: "publish",
        title: "交互原型预览",
        path: "https://preview.anna.local/prototype",
        summary: "可直接点击浏览器查看新版交互流程",
        workerCode: "FE-WORKER",
      });
      expect(pub.isError).toBe(false);
      const created = pub.data.deliverable as DeliverableDTO;
      expect(created.id.startsWith("deliv_")).toBe(true);
      expect(created.kind).toBe("web");
      expect(created.status).toBe("pending");

      await client.waitForEvent(
        (ev) =>
          ev.type === "deliverable.created" &&
          (ev.payload as { deliverable?: DeliverableDTO }).deliverable?.id === created.id,
      );

      // List pending via MCP
      const listed = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_deliverables", {
        action: "list",
        status: "pending",
      });
      expect(listed.isError).toBe(false);
      expect((listed.data.deliverables as DeliverableDTO[]).map((d) => d.id)).toEqual([created.id]);

      // Archive -> Unarchive -> Delete via MCP
      const arch = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_deliverables", {
        action: "archive",
        deliverableId: created.id,
      });
      expect(arch.isError).toBe(false);
      expect((arch.data.deliverable as DeliverableDTO).status).toBe("archived");

      const unarch = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_deliverables", {
        action: "unarchive",
        deliverableId: created.id,
      });
      expect(unarch.isError).toBe(false);
      expect((unarch.data.deliverable as DeliverableDTO).status).toBe("pending");

      // Missing required params returns MCP error
      const badPub = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_deliverables", {
        action: "publish",
        title: "missing path",
      });
      expect(badPub.isError).toBe(true);

      const badDel = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_deliverables", {
        action: "delete",
      });
      expect(badDel.isError).toBe(true);

      const del = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_deliverables", {
        action: "delete",
        deliverableId: created.id,
      });
      expect(del.isError).toBe(false);
      expect(del.data).toEqual({ deleted: true, deliverableId: created.id });
    } finally {
      await client.close();
      await env.cleanup();
    }
    },
    20_000,
  );
});
