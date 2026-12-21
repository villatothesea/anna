import { expect, open, test } from "nsh/test";
import type { Project, SubAgent } from "../client/types";
import { resolveMcpBindableAgents } from "./SettingsMcpTab";

test("Settings -> MCP tab renders server list, built-in anna notice, toggles, deletes, and syncs mcp.updated", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-mcp");

  expect(app.layout("id:settings-mcp-panel")).not.toBeNull();
  expect(app.layout("id:mcp-builtin-anna-notice")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("anna");

  // Demo servers rendered collapsed by default (Plugin-style collapsible row)
  expect(app.layout("id:mcp-server-row-mcp_demo_context7")).not.toBeNull();
  expect(app.layout("id:mcp-server-row-mcp_demo_filesystem")).not.toBeNull();
  expect(app.layout("id:mcp-server-body-mcp_demo_context7")).toBeNull();
  expect(app.layout("id:mcp-server-body-mcp_demo_filesystem")).toBeNull();
  expect(app.texts()).toContain("context7");
  expect(app.texts()).toContain("filesystem");

  // Toggle context7 off via the [ 启用 | 停用 ] SegmentedControl (C-029) right on the collapsed header
  expect(app.accessibility("id:mcp-toggle-mcp_demo_context7-on")?.selected).toBe(true);
  await app.press("id:mcp-toggle-mcp_demo_context7-off");
  expect(app.accessibility("id:mcp-toggle-mcp_demo_context7-off")?.selected).toBe(true);

  // Expand filesystem card -> delete -> removed from list
  await app.press("id:mcp-server-header-mcp_demo_filesystem");
  expect(app.layout("id:mcp-server-body-mcp_demo_filesystem")).not.toBeNull();
  await app.press("id:mcp-delete-mcp_demo_filesystem");
  expect(app.layout("id:mcp-server-row-mcp_demo_filesystem")).toBeNull();

  // Real-time mcp.updated event replaces server list
  await app.host.send("anna.event", {
    type: "mcp.updated",
    payload: {
      servers: [
        {
          id: "mcp_live_github",
          name: "github",
          description: "GitHub Issues & PRs",
          enabled: true,
          transport: "http",
          command: null,
          args: [],
          env: {},
          url: "https://api.githubcopilot.com/mcp/",
          headers: {},
          scope: "global",
          bindings: { groupIds: [], projectIds: [], subAgentIds: [] },
          createdAt: 1797150000000,
          updatedAt: 1797150000000,
        },
      ],
    },
  });

  expect(app.layout("id:mcp-server-row-mcp_live_github")).not.toBeNull();
  expect(app.layout("id:mcp-server-row-mcp_demo_context7")).toBeNull();
  expect(app.texts()).toContain("github");
});

test("Settings -> MCP tab creates stdio/http servers with targeted bindings and rejects reserved name anna", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-mcp");

  // 1. Open create form and test reserved name 'anna' rejection
  await app.press("id:mcp-open-add-btn");
  expect(app.layout("id:mcp-form-card")).not.toBeNull();

  await app.type("id:mcp-form-name", "anna");
  await app.type("id:mcp-form-command", "npx");
  await app.press("id:mcp-form-save");
  expect(app.layout("id:mcp-form-error")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("anna");

  // 2. Close & reopen cleanly to create a targeted stdio MCP with env + project & agent bindings
  await app.press("id:mcp-form-cancel");
  await app.press("id:mcp-open-add-btn");

  await app.type("id:mcp-form-name", "postgres");
  await app.type("id:mcp-form-desc", "Read-only DB query tool");
  await app.type("id:mcp-form-command", "uvx");
  await app.type("id:mcp-form-args", "mcp-server-postgres --readonly");

  // Add an ENV row
  await app.press("id:mcp-form-env-add");
  await app.type("id:mcp-form-env-key-0", "PG_SSL");
  await app.type("id:mcp-form-env-val-0", "require");

  // Switch scope to targeted and bind to project + agent
  await app.press("id:mcp-form-scope-targeted");
  expect(app.layout("id:mcp-form-bind-bindings-picker")).not.toBeNull();
  await app.press("id:mcp-form-bind-project-proj-app-core");
  await app.press("id:mcp-form-bind-agent-w-1");

  await app.press("id:mcp-form-save");

  // Form closes and new targeted server appears collapsed in list; expand to inspect endpoint
  expect(app.layout("id:mcp-form-card")).toBeNull();
  expect(app.texts().join("\n")).toContain("postgres");
  expect(app.texts().join("\n")).toContain("1 项目 · 1 Agent");
  // Expand the created postgres card (find its header by pressing or verifying after expand)
  await app.press("text:postgres");
  expect(app.texts().join("\n")).toContain("uvx mcp-server-postgres --readonly");

  // 3. Create an HTTP MCP server with headers
  await app.press("id:mcp-open-add-btn");
  await app.type("id:mcp-form-name", "linear-mcp");
  await app.press("id:mcp-form-transport-http");
  await app.type("id:mcp-form-url", "https://mcp.linear.app/mcp");
  await app.press("id:mcp-form-header-add");
  await app.type("id:mcp-form-header-key-0", "Authorization");
  await app.type("id:mcp-form-header-val-0", "Bearer test-token");
  await app.press("id:mcp-form-save");

  expect(app.layout("id:mcp-form-card")).toBeNull();
  expect(app.texts()).toContain("linear-mcp");
  await app.press("text:linear-mcp");
  expect(app.texts()).toContain("https://mcp.linear.app/mcp");
});

test("Settings -> MCP tab validates and imports MCP JSON with preview, errors, scope, and overwrite", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-mcp");

  await app.press("id:mcp-open-import-btn");
  expect(app.layout("id:mcp-import-card")).not.toBeNull();

  // 1. Invalid JSON shows error
  await app.type("id:mcp-import-json-input", "{ bad json");
  await app.press("id:mcp-import-validate-btn");
  expect(app.layout("id:mcp-import-errors")).not.toBeNull();

  // 2. Reopen import panel and paste valid Claude/Cursor mcpServers JSON
  await app.press("id:mcp-import-cancel");
  await app.press("id:mcp-open-import-btn");

  const validJson = JSON.stringify({
    mcpServers: {
      sentry: {
        url: "https://mcp.sentry.dev/sse",
      },
      playwright: {
        command: "npx",
        args: ["-y", "@playwright/mcp@latest"],
      },
    },
  });

  await app.type("id:mcp-import-json-input", validJson);
  await app.press("id:mcp-import-validate-btn");

  expect(app.layout("id:mcp-import-errors")).toBeNull();
  expect(app.layout("id:mcp-import-preview-row-sentry")).not.toBeNull();
  expect(app.layout("id:mcp-import-preview-row-playwright")).not.toBeNull();

  // Choose targeted scope + bind project + enable overwrite
  await app.press("id:mcp-import-scope-targeted");
  await app.press("id:mcp-import-bind-project-proj-api-service");
  await app.press("id:mcp-import-overwrite-toggle");

  // Submit import
  await app.press("id:mcp-import-submit-btn");

  expect(app.layout("id:mcp-import-card")).toBeNull();
  expect(app.layout("id:mcp-import-result")).not.toBeNull();
  const texts = app.texts().join("\n");
  expect(texts).toContain("sentry");
  expect(texts).toContain("playwright");
  expect(texts).toContain("已导入 2 项");
});

function makeSubAgent(overrides: Partial<SubAgent> & { id: string; code: string }): SubAgent {
  return {
    role: "worker",
    cli: "claude",
    status: "waiting",
    branch: "wt/test",
    taskSummary: "",
    messages: [],
    checklist: [],
    ...overrides,
  } as SubAgent;
}

function makeProject(overrides: Partial<Project> & { id: string; name: string; agents: SubAgent[] }): Project {
  return {
    path: "/tmp/proj",
    selectedAgentId: overrides.agents[0]?.id ?? "",
    decisions: [],
    ...overrides,
  } as Project;
}

test("resolveMcpBindableAgents strictly matches LeftSidebar visibility/order and gracefully preserves bound historical IDs", () => {
  const runningAg = makeSubAgent({ id: "sa-run", code: "FE-WORKER", status: "running" });
  const reviewAg = makeSubAgent({ id: "sa-rev", code: "BE-WORKER", status: "review" });
  const waitingAg = makeSubAgent({ id: "sa-wait", code: "QA-WORKER", status: "waiting" });
  const mergedAg = makeSubAgent({ id: "sa-merged", code: "OLD-MERGED", status: "review", merged: true });
  const okAg = makeSubAgent({ id: "sa-ok", code: "OLD-OK", status: "ok" });
  const archivedAg = makeSubAgent({ id: "sa-arch", code: "OLD-ARCH", status: "waiting", archived: true });
  const archivedAtAg = makeSubAgent({
    id: "sa-arch-ts",
    code: "OLD-ARCH-TS",
    status: "waiting",
    archivedAt: 1797150000000,
  });
  const discardedAg = makeSubAgent({ id: "sa-disc", code: "OLD-DISC", status: "waiting", discarded: true });
  const discardedStatusAg = makeSubAgent({ id: "sa-disc-st", code: "OLD-DISC-ST", status: "discarded" });

  const projActive = makeProject({
    id: "proj-anna",
    name: "PROJECT ANNA",
    agents: [
      waitingAg,
      mergedAg,
      okAg,
      archivedAg,
      archivedAtAg,
      discardedAg,
      discardedStatusAg,
      reviewAg,
      runningAg,
    ],
  });
  const projArchived = makeProject({
    id: "proj-old",
    name: "ARCHIVED PROJ",
    archived: true,
    agents: [makeSubAgent({ id: "sa-old-proj", code: "OLD-P", status: "running" })],
  });

  // 1. Default unselected: only left-sidebar visible agents in active projects, in sidebar priority order
  const opts = resolveMcpBindableAgents({
    activeProjects: [projActive],
    allProjects: [projActive, projArchived],
    botGroups: [],
    isSubAgentActive: (a) => a.status === "running",
    pendingCount: () => 0,
    selectedSubAgentIds: [],
  });
  expect(opts.map((o) => o.id)).toEqual(["sa-run", "sa-rev", "sa-wait"]);
  expect(opts.map((o) => `${o.projectName} / ${o.code}`)).toEqual([
    "PROJECT ANNA / FE-WORKER",
    "PROJECT ANNA / BE-WORKER",
    "PROJECT ANNA / QA-WORKER",
  ]);

  // 2. Existing historical or deleted bound IDs are preserved gracefully without crashing
  const withHistorical = resolveMcpBindableAgents({
    activeProjects: [projActive],
    allProjects: [projActive, projArchived],
    botGroups: [],
    isSubAgentActive: (a) => a.status === "running",
    pendingCount: () => 0,
    selectedSubAgentIds: ["sa-merged", "sa-deleted-ghost"],
  });
  expect(withHistorical.map((o) => o.id)).toEqual([
    "sa-run",
    "sa-rev",
    "sa-wait",
    "sa-merged",
    "sa-deleted-ghost",
  ]);
  expect(withHistorical[3]).toEqual({
    id: "sa-merged",
    code: "OLD-MERGED",
    projectName: "PROJECT ANNA",
    historical: true,
  });
  expect(withHistorical[4]).toEqual({
    id: "sa-deleted-ghost",
    code: "sa-deleted-ghost",
    projectName: "",
    historical: true,
  });
});
