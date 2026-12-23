import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  computeMinimumNodeSize,
  estimateTextWidth,
  normalizeScratchpadScene,
} from "@anna/shared";
import {
  buildAnnaGlobalSystemPrompt,
  buildSubAgentSystemPrompt,
  SCRATCHPAD_DRAWING_SKILL_BLOCK,
} from "../src/harness/prompt-builder.ts";
import { SCRATCHPAD_TOOL_DESCRIPTION } from "../src/mcp/tools/scratchpad.tool.ts";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

async function listAnnaMcpTools(
  httpUrl: string,
  token: string,
): Promise<Array<{ name: string; description?: string }>> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const body = (await res.json()) as { result?: { tools?: Array<{ name: string; description?: string }> } };
  return body.result?.tools ?? [];
}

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

describe("T71: Ephemeral Freeform Scratchpad Canvas (RAM-only + MCP Push + Skill/Gate)", () => {
  test("T71.1: normalizeScratchpadScene snaps to 8px grid, prevents CJK/Latin text overflow, and orders frames behind nodes", () => {
    const normalized = normalizeScratchpadScene({
      title: "  System Flow  ",
      nodes: [
        {
          id: "svc",
          shape: "rect",
          x: 13,
          y: 27,
          width: 40, // intentionally way too small for CJK label
          height: 24,
          label: "网关鉴权与会话路由服务",
          sublabel: "HTTP/WS Gateway",
          tone: "accent",
        },
        {
          id: "dec",
          shape: "diamond",
          x: 300,
          y: 20,
          width: 48, // intentionally too small for diamond inscribed text
          height: 32,
          label: "Token 有效？",
        },
        {
          id: "grp",
          shape: "frame",
          x: 5,
          y: 3,
          width: 520,
          height: 240,
          label: "Core Boundary",
        },
      ],
      edges: [
        { from: "svc", to: "dec", label: "verify" },
        { from: "svc", to: "missing_node", label: "should drop" },
        { from: "svc", to: "svc", label: "self loop should drop" },
      ],
    });

    expect(normalized.title).toBe("System Flow");
    // Frame ordered first (painter's order)
    expect(normalized.nodes[0]?.id).toBe("grp");
    expect(normalized.nodes[0]?.shape).toBe("frame");

    const svc = normalized.nodes.find((n) => n.id === "svc")!;
    const dec = normalized.nodes.find((n) => n.id === "dec")!;
    expect(Math.abs(svc.x % 8)).toBe(0);
    expect(Math.abs(svc.y % 8)).toBe(0);
    expect(svc.width % 8).toBe(0);
    expect(svc.height % 8).toBe(0);

    // Must expand cleanly so CJK text never overflows box
    const minSvc = computeMinimumNodeSize("rect", svc.label, svc.sublabel, svc.fontSize);
    expect(svc.width).toBeGreaterThanOrEqual(minSvc.width);
    expect(svc.height).toBeGreaterThanOrEqual(minSvc.height);
    expect(svc.width).toBeGreaterThan(estimateTextWidth("网关鉴权与会话路由服务", 13));

    // Diamond inscribed area requires generous expansion
    const minDec = computeMinimumNodeSize("diamond", dec.label, undefined, dec.fontSize);
    expect(dec.width).toBeGreaterThanOrEqual(minDec.width);
    expect(dec.height).toBeGreaterThanOrEqual(minDec.height);

    // Dangling & self-loop edges dropped cleanly
    expect(normalized.edges).toHaveLength(1);
    expect(normalized.edges[0]).toMatchObject({
      from: "svc",
      to: "dec",
      label: "verify",
      arrow: "end",
      lineStyle: "solid",
    });

    // Auto-expanding pill inside a tight frame must auto-expand the enclosing frame (zero boundary overflow)
    const enclosed = normalizeScratchpadScene({
      nodes: [
        { id: "bottom_frame", shape: "frame", x: 32, y: 200, width: 320, height: 120, label: "交付阶段" },
        { id: "pill_deliver", shape: "pill", x: 40, y: 236, width: 104, height: 40, label: "自动打包交付" },
      ],
      edges: [],
    });
    const f = enclosed.nodes.find((n) => n.id === "bottom_frame")!;
    const p = enclosed.nodes.find((n) => n.id === "pill_deliver")!;
    expect(f.x).toBeLessThanOrEqual(p.x - 20);
    expect(f.x + f.width).toBeGreaterThanOrEqual(p.x + p.width + 20);
    expect(f.y).toBeLessThanOrEqual(p.y - 40);
    expect(f.y + f.height).toBeGreaterThanOrEqual(p.y + p.height + 20);
  });

  test("T71.2: Scheme B persistence — anna_push_scratchpad saves new history boards, CRUD RPCs work, max 30 pruned, ZERO SQLite journal writes", async () => {
    const env = await createTestDaemon();
    const ws = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const annaMcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const workerMcp = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: "proj_demo",
        subAgentId: "sa_demo",
      });

      // Tool must be registered in both ANNA global & Worker scopes with Anti-Spam Gate + Portrait Layout + Drawing Skill rules
      const annaTools = await listAnnaMcpTools(env.httpUrl, annaMcp.token);
      const workerTools = await listAnnaMcpTools(env.httpUrl, workerMcp.token);
      const annaTool = annaTools.find((t) => t.name === "anna_push_scratchpad");
      const workerTool = workerTools.find((t) => t.name === "anna_push_scratchpad");
      expect(annaTool).toBeDefined();
      expect(workerTool).toBeDefined();
      expect(annaTool?.description).toContain("ANTI-SPAM GATE");
      expect(annaTool?.description).toContain("PORTRAIT RIGHT-PANE LAYOUT NORM");
      expect(annaTool?.description).toContain("520~600px");
      expect(annaTool?.description).toContain("2 columns");
      expect(annaTool?.description).toContain("96px");
      expect(annaTool?.description).toContain("Zero Text Overflow");
      expect(annaTool?.description).toContain("Grid & Equal Spacing");

      const journalBefore = env.daemon.journal.getLatestSeqId();
      const pushedPromise = ws.waitForEvent((ev) => ev.type === "scratchpad.pushed", 3000);

      const res1 = await callAnnaMcpTool(env.httpUrl, annaMcp.token, "anna_push_scratchpad", {
        title: "Two-Tier Architecture",
        nodes: [
          { id: "a", shape: "pill", x: 0, y: 0, label: "ANNA 总控", tone: "accent" },
          { id: "b", shape: "rect", x: 240, y: 0, label: "Worker 节点", sublabel: "Worktree" },
        ],
        edges: [{ from: "a", to: "b", label: "dispatch" }],
      });
      expect(res1.isError).toBe(false);
      expect(res1.data).toMatchObject({ pushed: true, nodeCount: 2, edgeCount: 1 });
      const board1Id = String(res1.data.id);
      expect(board1Id.startsWith("sp_")).toBe(true);

      const pushedEv = await pushedPromise;
      expect(pushedEv.type).toBe("scratchpad.pushed");
      expect(pushedEv.transient).toBe(true);
      expect(pushedEv.seqId).toBe(0);

      // Second push creates a SECOND history board without overwriting the first!
      const res2 = await callAnnaMcpTool(env.httpUrl, annaMcp.token, "anna_push_scratchpad", {
        title: "Second Diagram",
        nodes: [{ id: "x", shape: "rect", x: 40, y: 40, label: "New Node" }],
        edges: [],
      });
      expect(res2.isError).toBe(false);
      const board2Id = String(res2.data.id);
      expect(board2Id).not.toBe(board1Id);

      // Late-connecting client sees BOTH boards in `scratchpad.list` and can read either via `scratchpad.get`
      const lateWs = await TestWsClient.connect(env.wsUrl, env.token);
      try {
        const listed = await lateWs.call("scratchpad.list", {});
        expect(listed.activeId).toBe(board2Id);
        expect(listed.items).toHaveLength(2);
        expect(listed.items.map((x: { id: string }) => x.id)).toContain(board1Id);
        expect(listed.items.map((x: { id: string }) => x.id)).toContain(board2Id);

        const fetched1 = await lateWs.call("scratchpad.get", { id: board1Id });
        expect(fetched1.record?.id).toBe(board1Id);
        expect(fetched1.record?.title).toBe("Two-Tier Architecture");
        expect(fetched1.record?.nodes).toHaveLength(2);

        // User auto-save updates board1 + persists viewport on disk
        const saved = await lateWs.call("scratchpad.save", {
          id: board1Id,
          title: "Two-Tier Edited",
          scene: {
            title: "Two-Tier Edited",
            nodes: [
              { id: "a", shape: "pill", x: 16, y: 16, width: 144, height: 44, label: "ANNA 总控" },
            ],
            edges: [],
          },
          viewport: { x: 120, y: -45, zoom: 1.25 },
        });
        expect(saved.record.title).toBe("Two-Tier Edited");
        expect(saved.record.viewport).toEqual({ x: 120, y: -45, zoom: 1.25 });

        // Reloading ScratchpadService from disk preserves saved boards & viewport
        const { ScratchpadService } = await import("../src/orchestrator/scratchpad-service.ts");
        const reloaded = new ScratchpadService({
          journal: env.daemon.journal,
          scratchpadsDir: env.daemon.paths.scratchpadsDir,
        });
        const reloaded1 = reloaded.get(board1Id);
        expect(reloaded1.record?.title).toBe("Two-Tier Edited");
        expect(reloaded1.record?.viewport).toEqual({ x: 120, y: -45, zoom: 1.25 });

        // Create blank board & delete it
        const createdBlank = await lateWs.call("scratchpad.create", { title: "Blank Sketch" });
        expect(createdBlank.record.nodes).toHaveLength(0);
        const delRes = await lateWs.call("scratchpad.delete", { id: createdBlank.record.id });
        expect(delRes.deleted).toBe(true);
        expect(delRes.items.some((i: { id: string }) => i.id === createdBlank.record.id)).toBe(false);

        // Clear active board clears its nodes & broadcasts transient event
        const clearPromise = ws.waitForEvent((ev) => ev.type === "scratchpad.cleared", 3000);
        const cleared = await ws.call("scratchpad.clear", { id: board2Id });
        expect(cleared).toMatchObject({ cleared: true });
        const clearEv = await clearPromise;
        expect(clearEv.type).toBe("scratchpad.cleared");
        expect(clearEv.transient).toBe(true);
        const afterClear = await lateWs.call("scratchpad.get", { id: board2Id });
        expect(afterClear.record?.nodes).toHaveLength(0);

        // Retention cap: creating >30 boards auto-prunes oldest down to 30
        for (let i = 0; i < 33; i++) {
          await lateWs.call("scratchpad.create", { title: `Cap Board ${i}` });
        }
        const cappedList = await lateWs.call("scratchpad.list", {});
        expect(cappedList.items.length).toBe(30);

        // Zero SQLite event_journal bloat across all scratchpad operations
        expect(env.daemon.journal.getLatestSeqId()).toBe(journalBefore);
      } finally {
        lateWs.close();
      }
    } finally {
      ws.close();
      await env.cleanup();
    }
  });

  test("T71.3: scratchpad.saveExport writes manual SVG/PNG export safely and sanitizes filename", async () => {
    const env = await createTestDaemon();
    const ws = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const exportDir = join(env.tempRoot, "manual-exports");
      const svgContent = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"></svg>';
      const res = await ws.call("scratchpad.saveExport", {
        format: "svg",
        filename: "../../evil/path/arch:diagram?.svg",
        contentBase64: Buffer.from(svgContent, "utf8").toString("base64"),
        directory: exportDir,
      });

      // Directory traversal stripped; saved strictly inside exportDir
      expect(res.path.startsWith(exportDir)).toBe(true);
      expect(res.filename.endsWith(".svg")).toBe(true);
      expect(res.filename).not.toContain("..");
      expect(existsSync(res.path)).toBe(true);
      expect(readFileSync(res.path, "utf8")).toBe(svgContent);
    } finally {
      ws.close();
      await env.cleanup();
    }
  });

  test("T71.4: System prompts embed Drawing Skill + Anti-Spam Gate without truncation or KV-cache drift", () => {
    const p1 = buildAnnaGlobalSystemPrompt({ globalMemory: [], userName: "VILLA" });
    const p2 = buildAnnaGlobalSystemPrompt({ globalMemory: [], userName: "VILLA" });
    // Byte-identical across turns (Prefix KV-Cache safe)
    expect(p1).toBe(p2);
    expect(p1).not.toContain("truncated to preserve O(1) token budget");
    expect(p1).toContain("anna_push_scratchpad");
    expect(p1).toContain("防乱用门控");
    expect(p1).toContain("竖屏构图规范");
    expect(p1).toContain("520~600px");
    expect(p1).toContain("每行最多 2 列");
    expect(p1).toContain("文字绝不溢出框");
    expect(p1).toContain("对齐与等距");

    const wp = buildSubAgentSystemPrompt({
      project: {
        id: "p1",
        name: "Demo",
        rootPath: "/tmp/demo",
        defaultBranch: "main",
        color: "#88C0D0",
        orchestratorCli: "claude",
        modelConfig: null,
        systemPrompt: null,
        description: null,
        groupId: null,
        permissionPolicy: null,
        botKind: "dev",
        verifyCmd: null,
        costBudgetUsd: 0,
        costSpentUsd: 0,
        memoryVersion: 1,
        archivedAt: null,
        createdAt: 1,
        updatedAt: 1,
      } as unknown as Parameters<typeof buildSubAgentSystemPrompt>[0]["project"],
      subAgent: {
        id: "sa1",
        projectId: "p1",
        code: "W1",
        branch: "wt/w1",
        worktreePath: "/tmp/wt",
        portOffset: 100,
        cliDriver: "claude",
        isolationMode: "worktree",
        status: "running",
        taskTitle: "Test",
        taskSpecMd: "Spec",
        allowedPaths: ["src/**"],
        scopeViolations: [],
        diffAdd: 0,
        diffDel: 0,
        verifyPassed: null,
        checklist: [],
        bypassOrchestrator: false,
        createdAt: 1,
        updatedAt: 1,
      } as unknown as Parameters<typeof buildSubAgentSystemPrompt>[0]["subAgent"],
      globalMemory: [],
      upstreamHandoffs: [],
      userName: "VILLA",
    });
    expect(wp).toContain(SCRATCHPAD_DRAWING_SKILL_BLOCK);
    expect(SCRATCHPAD_TOOL_DESCRIPTION).toContain("ANTI-SPAM GATE");
  });
});
