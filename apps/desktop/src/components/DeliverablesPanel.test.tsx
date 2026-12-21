import { expect, open, test } from "nsh/test";
import {
  isAbsoluteDeliverablePath,
  resolveDeliverableLocalPath,
} from "../../../../packages/shared/src/deliverables";
import {
  isDeliverableWebUrl,
  partitionDeliverables,
  resolveDeliverableKindVisual,
} from "./DeliverablesPanel";
import type { DeliverableItem } from "../client/types";
import { getThemePalette } from "../theme/nord";

function makeDeliverable(overrides: Partial<DeliverableItem> = {}): DeliverableItem {
  const now = Date.now();
  return {
    id: overrides.id ?? "deliv_1",
    projectId: overrides.projectId ?? null,
    projectName: overrides.projectName ?? null,
    subAgentId: overrides.subAgentId ?? null,
    workerCode: overrides.workerCode ?? null,
    title: overrides.title ?? "测试交付物",
    summary: overrides.summary ?? null,
    path: overrides.path ?? "E:\\Output\\report.pdf",
    kind: overrides.kind ?? "doc",
    status: overrides.status ?? "pending",
    viewedAt: overrides.viewedAt ?? null,
    archivedAt: overrides.archivedAt ?? null,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

test("DeliverablesPanel pure helpers: web URL detection, kind visuals & project-scoped partitioning", () => {
  expect(isDeliverableWebUrl("https://example.com/demo")).toBe(true);
  expect(isDeliverableWebUrl("http://127.0.0.1:4173")).toBe(true);
  expect(isDeliverableWebUrl("E:\\Repo\\index.html")).toBe(false);

  const dark = getThemePalette("dark");
  expect(resolveDeliverableKindVisual("image", dark).icon).toBe("image");
  expect(resolveDeliverableKindVisual("doc", dark).icon).toBe("file-text");
  expect(resolveDeliverableKindVisual("web", dark).icon).toBe("globe");
  expect(resolveDeliverableKindVisual("exe", dark).icon).toBe("bolt");
  expect(resolveDeliverableKindVisual("archive", dark).icon).toBe("folder-tree");
  expect(resolveDeliverableKindVisual("folder", dark).icon).toBe("folder");
  expect(resolveDeliverableKindVisual("other", dark).icon).toBe("file-code");

  const items: DeliverableItem[] = [
    makeDeliverable({ id: "d1", projectId: "p1", status: "pending", createdAt: 100 }),
    makeDeliverable({ id: "d2", projectId: "p1", status: "pending", createdAt: 300 }),
    makeDeliverable({ id: "d3", projectId: "p2", status: "archived", archivedAt: 200 }),
    makeDeliverable({ id: "d4", projectId: "p1", status: "archived", archivedAt: 500 }),
  ];

  const all = partitionDeliverables(items, null);
  expect(all.pending.map((d) => d.id)).toEqual(["d2", "d1"]);
  expect(all.archived.map((d) => d.id)).toEqual(["d4", "d3"]);

  const scoped = partitionDeliverables(items, "p1");
  expect(scoped.pending.map((d) => d.id)).toEqual(["d2", "d1"]);
  expect(scoped.archived.map((d) => d.id)).toEqual(["d4"]);

  // C-078: Deliverable local path resolution (relative -> project root, Windows backslash normalization)
  expect(isAbsoluteDeliverablePath("docs/design/anna-anatomy-website-demo.html")).toBe(false);
  expect(isAbsoluteDeliverablePath("C:\\workspace\\project\\docs\\demo.html")).toBe(true);
  expect(isAbsoluteDeliverablePath("C:/workspace/project/docs/demo.html")).toBe(true);
  expect(isAbsoluteDeliverablePath("/Users/dev/anna/docs/spec.md")).toBe(true);

  expect(
    resolveDeliverableLocalPath(
      "docs/design/anna-anatomy-website-demo.html",
      "C:\\workspace\\project",
    ),
  ).toBe("C:\\workspace\\project\\docs\\design\\anna-anatomy-website-demo.html");
  expect(
    resolveDeliverableLocalPath(
      "./docs/design/2026-12-18-anna-anatomy-website-spec.md",
      "C:/workspace/project/",
    ),
  ).toBe("C:\\workspace\\project\\docs\\design\\2026-12-18-anna-anatomy-website-spec.md");
  expect(
    resolveDeliverableLocalPath("E:/Output/demo.html", "C:\\workspace\\project"),
  ).toBe("E:\\Output\\demo.html");
  expect(
    resolveDeliverableLocalPath("docs/design/demo.html#hero", "C:\\workspace\\project"),
  ).toBe("C:\\workspace\\project\\docs\\design\\demo.html#hero");
  expect(resolveDeliverableLocalPath("docs/spec.md", "/Users/dev/anna")).toBe(
    "/Users/dev/anna/docs/spec.md",
  );
  expect(
    resolveDeliverableLocalPath("https://preview.example.com/v2", "C:\\workspace\\project"),
  ).toBe("https://preview.example.com/v2");
  expect(
    resolveDeliverableLocalPath("../../Windows/System32/cmd.exe", "C:\\workspace\\project"),
  ).toBe("../../Windows/System32/cmd.exe");
});

test("DeliverablesPanel headless UI: renders above Project Overview, compacts when empty, auto-expands on live events, routes open/reveal/viewed/archive/unarchive/delete & pages history", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  const rpcCalls = (method: string) =>
    app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
      .filter((r) => r.method === method);

  // 1. Empty state is completely hidden (renders nothing, 0 height) while Pending Decisions sit at top
  expect(app.layout("id:briefing-deliverables-panel")).toBeNull();
  const decisionsLayout = app.layout("id:overview-section-needs-you");
  const boardLayout = app.layout("id:briefing-v2-board");
  expect(decisionsLayout).not.toBeNull();
  expect(boardLayout).not.toBeNull();
  expect(decisionsLayout!.y + decisionsLayout!.height).toBeLessThanOrEqual(boardLayout!.y + 1);

  // 2. Real-time deliverable.created mounts Deliverables Panel strictly between Pending Decisions & Briefing V2 Board
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 9101,
    type: "deliverable.created",
    payload: {
      deliverable: makeDeliverable({
        id: "deliv_img",
        title: "设计稿切图",
        summary: "首页新版明暗双主题视觉稿",
        path: "E:\\Output\\hero.png",
        kind: "image",
        projectName: "PROJECT ANNA",
        workerCode: "FE-WORKER",
        createdAt: now - 60_000,
      }),
    },
  });
  const panelLayoutAfter = app.layout("id:briefing-deliverables-panel");
  const decisionsAfter = app.layout("id:overview-section-needs-you");
  const boardAfter = app.layout("id:briefing-v2-board");
  expect(panelLayoutAfter).not.toBeNull();
  expect(decisionsAfter!.y + decisionsAfter!.height).toBeLessThanOrEqual(panelLayoutAfter!.y + 1);
  expect(panelLayoutAfter!.y + panelLayoutAfter!.height).toBeLessThanOrEqual(boardAfter!.y + 1);
  await app.host.send("anna.event", {
    seqId: 9102,
    type: "deliverable.created",
    payload: {
      deliverable: makeDeliverable({
        id: "deliv_html",
        title: "交互原型页",
        path: "E:\\Output\\demo.html",
        kind: "web",
        createdAt: now - 30_000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9103,
    type: "deliverable.created",
    payload: {
      deliverable: makeDeliverable({
        id: "deliv_url",
        title: "在线预览地址",
        path: "https://preview.example.com/v2",
        kind: "web",
        createdAt: now - 10_000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9104,
    type: "deliverable.created",
    payload: {
      deliverable: makeDeliverable({
        id: "deliv_exe",
        title: "便携安装包",
        path: "E:\\Output\\ANNA-Setup.exe",
        kind: "exe",
        createdAt: now,
      }),
    },
  });

  expect(app.layout("id:briefing-deliverables-empty-compact")).toBeNull();
  expect(app.layout("id:briefing-deliverables-pending-list")).not.toBeNull();
  expect(app.layout("id:briefing-deliverables-archive-all")).not.toBeNull();
  expect(app.layout("id:deliverable-summary-deliv_img")).not.toBeNull();
  expect(app.layout("id:deliverable-worker-deliv_img")).not.toBeNull();
  // HTTP URL hides reveal-in-folder button; local files show it
  expect(app.layout("id:deliverable-reveal-deliv_url")).toBeNull();
  expect(app.layout("id:deliverable-reveal-deliv_img")).not.toBeNull();

  // 4. Clicking main rows dispatches correct open mode + markViewed (shows 「已阅」 badge without archiving)
  await app.press("id:deliverable-row-deliv_img");
  expect(rpcCalls("fs.openPath").at(-1)?.params).toEqual({
    path: "E:\\Output\\hero.png",
    mode: "open",
  });
  expect(rpcCalls("deliverables.markViewed").at(-1)?.params).toEqual({ id: "deliv_img" });
  expect(app.layout("id:deliverable-viewed-badge-deliv_img")).not.toBeNull();

  await app.press("id:deliverable-row-deliv_html");
  expect(rpcCalls("fs.openPath").at(-1)?.params).toEqual({
    path: "E:\\Output\\demo.html",
    mode: "browser",
  });

  await app.press("id:deliverable-row-deliv_exe");
  expect(rpcCalls("fs.openPath").at(-1)?.params).toEqual({
    path: "E:\\Output\\ANNA-Setup.exe",
    mode: "open",
  });

  await app.press("id:deliverable-row-deliv_url");
  expect(app.openedUrls()).toContain("https://preview.example.com/v2");
  expect(rpcCalls("deliverables.markViewed").at(-1)?.params).toEqual({ id: "deliv_url" });

  // 5. Clicking Reveal button triggers fs.openPath(mode: "reveal") and does NOT bubble to open/markViewed
  const markViewedCountBeforeReveal = rpcCalls("deliverables.markViewed").length;
  await app.press("id:deliverable-reveal-deliv_exe");
  expect(rpcCalls("fs.openPath").at(-1)?.params).toEqual({
    path: "E:\\Output\\ANNA-Setup.exe",
    mode: "reveal",
  });
  expect(rpcCalls("deliverables.markViewed").length).toBe(markViewedCountBeforeReveal);

  // 5b. C-078: Relative-path pending deliverable resolves against project root (`C:\workspace\project`)
  //     with Windows backslashes on BOTH reveal-in-folder and row open!
  await app.host.send("anna.event", {
    seqId: 91045,
    type: "deliverable.created",
    payload: {
      deliverable: makeDeliverable({
        id: "deliv_rel_html",
        projectId: "proj-app-core",
        projectName: "App-Core",
        title: "Anatomy 官网交互 Demo",
        path: "docs/design/anna-anatomy-website-demo.html",
        kind: "web",
        createdAt: now + 1000,
      }),
    },
  });
  const markViewedBeforeRelReveal = rpcCalls("deliverables.markViewed").length;
  await app.press("id:deliverable-reveal-deliv_rel_html");
  expect(rpcCalls("fs.openPath").at(-1)?.params).toEqual({
    path: "C:\\workspace\\project\\docs\\design\\anna-anatomy-website-demo.html",
    mode: "reveal",
  });
  expect(rpcCalls("deliverables.markViewed").length).toBe(markViewedBeforeRelReveal);

  await app.press("id:deliverable-row-deliv_rel_html");
  expect(rpcCalls("fs.openPath").at(-1)?.params).toEqual({
    path: "C:\\workspace\\project\\docs\\design\\anna-anatomy-website-demo.html",
    mode: "browser",
  });
  await app.press("id:deliverable-archive-deliv_rel_html");

  // 6. Single archive moves row out of pending without triggering open
  const fsOpenCountBeforeArchive = rpcCalls("fs.openPath").length;
  await app.press("id:deliverable-archive-deliv_img");
  expect(rpcCalls("deliverables.archive").at(-1)?.params).toEqual({ id: "deliv_img" });
  expect(rpcCalls("fs.openPath").length).toBe(fsOpenCountBeforeArchive);
  expect(app.layout("id:deliverable-row-deliv_img")).toBeNull();

  // 7. Archive All empties pending -> panel auto-collapses back to compact single line
  await app.press("id:briefing-deliverables-archive-all");
  expect(rpcCalls("deliverables.archiveAll").length).toBe(1);
  expect(app.layout("id:briefing-deliverables-empty-compact")).not.toBeNull();
  expect(app.layout("id:briefing-deliverables-pending-list")).toBeNull();

  // 8. Seed 9 more archived items (total 13 archived) to verify 10-per-page pagination, unarchive & delete
  const extraArchived = Array.from({ length: 9 }, (_, i) =>
    makeDeliverable({
      id: `deliv_hist_${i + 1}`,
      title: `历史交付物 #${i + 1}`,
      path: `E:\\Archive\\file-${i + 1}.md`,
      kind: "doc",
      status: "archived",
      archivedAt: now - (i + 10) * 60_000,
      createdAt: now - (i + 10) * 60_000,
    }),
  );
  await app.host.send("anna.event", {
    seqId: 9105,
    type: "deliverable.updated",
    payload: { deliverables: extraArchived },
  });

  // 8b. C-078: Reveal-in-folder AND row-click open inside Historical Deliverables drawer ALSO resolve relative paths cleanly
  await app.host.send("anna.event", {
    seqId: 91055,
    type: "deliverable.created",
    payload: {
      deliverable: makeDeliverable({
        id: "deliv_hist_rel",
        projectId: "proj-app-core",
        projectName: "App-Core",
        title: "Anatomy 官网规格文档",
        path: "docs/design/2026-12-18-anna-anatomy-website-spec.md",
        kind: "doc",
        status: "archived",
        archivedAt: now - 1000,
        createdAt: now - 1000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 91056,
    type: "deliverable.created",
    payload: {
      deliverable: makeDeliverable({
        id: "deliv_hist_web_rel",
        projectId: null,
        projectName: "App-Core",
        title: "Anatomy 官网历史预览",
        path: "docs/design/anna-anatomy-website-demo.html",
        kind: "web",
        status: "archived",
        archivedAt: now - 500,
        createdAt: now - 500,
      }),
    },
  });

  // Expand History drawer
  await app.press("id:briefing-deliverables-history-toggle");
  expect(app.layout("id:briefing-deliverables-history-section")).not.toBeNull();
  expect(app.layout("id:briefing-deliverables-history-show-more")).not.toBeNull();
  await app.press("id:deliverable-reveal-deliv_hist_rel");
  expect(rpcCalls("fs.openPath").at(-1)?.params).toEqual({
    path: "C:\\workspace\\project\\docs\\design\\2026-12-18-anna-anatomy-website-spec.md",
    mode: "reveal",
  });
  // Clicking a historical `web` relative-path `.html` row (even when projectId is null and only projectName matches)
  // resolves against the matched project root and opens in browser!
  await app.press("id:deliverable-row-deliv_hist_web_rel");
  expect(rpcCalls("fs.openPath").at(-1)?.params).toEqual({
    path: "C:\\workspace\\project\\docs\\design\\anna-anatomy-website-demo.html",
    mode: "browser",
  });
  // First 10 mounted; 16th item hidden until Show More
  expect(app.layout("id:deliverable-row-deliv_hist_9")).toBeNull();

  await app.press("id:briefing-deliverables-history-show-more");
  expect(app.layout("id:deliverable-row-deliv_hist_9")).not.toBeNull();

  // Unarchive brings item back to pending and auto-expands panel
  await app.press("id:deliverable-unarchive-deliv_hist_9");
  expect(rpcCalls("deliverables.unarchive").at(-1)?.params).toEqual({ id: "deliv_hist_9" });
  expect(app.layout("id:briefing-deliverables-pending-list")).not.toBeNull();
  expect(app.layout("id:deliverable-archive-deliv_hist_9")).not.toBeNull();

  // Delete removes record from history
  await app.press("id:deliverable-delete-deliv_hist_1");
  expect(rpcCalls("deliverables.delete").at(-1)?.params).toEqual({ id: "deliv_hist_1" });
  expect(app.layout("id:deliverable-row-deliv_hist_1")).toBeNull();

  // Real-time deliverable.deleted removes item pushed by another client/MCP
  await app.host.send("anna.event", {
    seqId: 9106,
    type: "deliverable.deleted",
    payload: { deliverableId: "deliv_hist_9" },
  });
  expect(app.layout("id:deliverable-row-deliv_hist_9")).toBeNull();
  expect(app.layout("id:briefing-deliverables-empty-compact")).not.toBeNull();
});
