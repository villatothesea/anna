/**
 * T35: Tier 1 ANNA `anna_update_project` MCP tool (partial/full modelConfig, catalog validation,
 * name/description/groupId/permissionPolicy updates, live WS `project.updated` broadcast)
 * and tightened user addressing prompt directive across ANNA global & Project Captain.
 */
import { describe, expect, test } from "bun:test";
import type { CliSupplyItemDTO, ProjectSummaryDTO } from "@anna/shared";
import type { AgentTurnRequest, AgentTurnResult } from "../src/harness/driver.interface.ts";
import type { ProjectRecord } from "../src/db/repos/project.repo.ts";
import {
  buildAnnaGlobalSystemPrompt,
  buildCaptainSystemPrompt,
  buildUserAddressingDirective,
} from "../src/harness/prompt-builder.ts";
import {
  createTestDaemon,
  createTestGitRepo,
  TestWsClient,
  waitUntil,
  type TestEnv,
} from "./helpers.ts";

const FAKE_SUPPLY: CliSupplyItemDTO[] = (
  [
    [
      "antigravity",
      "Antigravity",
      [
        { id: "gemini-4-neon", label: "Gemini 4 Neon", thinkingLevels: ["low", "medium", "high", "extra"] },
        { id: "gemini-3-pro", label: "Gemini 3 Pro" },
      ],
    ],
    [
      "claude",
      "Claude Code",
      [
        { id: "claude-opus-4-6", label: "Claude Opus 4.6" },
        { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
      ],
    ],
    ["codex", "Codex", [{ id: "gpt-5-codex", label: "GPT-5 Codex" }]],
    ["opencode", "OpenCode", []],
  ] as const
).map(([id, displayName, models]) => ({
  id,
  displayName,
  tier: "primary",
  installed: models.length > 0,
  ready: models.length > 0,
  executablePath: null,
  version: null,
  preferredTransport: "stream_json",
  supportsAcp: true,
  supportsStreamJson: true,
  supportsNativeFork: true,
  defaultModelId: models[0]?.id ?? null,
  models: models.map((m) => ({
    ...m,
    thinkingLevels: "thinkingLevels" in m ? [...m.thinkingLevels] : undefined,
  })),
}));

function stubCatalog(env: TestEnv): void {
  (env.daemon.cliRegistry as unknown as { list: () => Promise<CliSupplyItemDTO[]> }).list = async () => FAKE_SUPPLY;
}

function okResult(text: string, sid: string): AgentTurnResult {
  return { text, externalSid: sid, costUsd: 0, exitCode: 0, aborted: false };
}

async function mcpRequest(
  env: TestEnv,
  token: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<unknown> {
  const res = await fetch(`${env.httpUrl}/mcp?st=${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  });
  expect(res.status).toBe(200);
  return await res.json();
}

async function mcpCall(
  env: TestEnv,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; json: unknown }> {
  const body = (await mcpRequest(env, token, "tools/call", { name, arguments: args })) as {
    result?: { isError?: boolean; content?: Array<{ text: string }> };
    error?: { message: string };
  };
  const text = body.result?.content?.[0]?.text ?? body.error?.message ?? "";
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { isError: Boolean(body.result?.isError) || Boolean(body.error), text, json };
}

describe("T35.1 anna_update_project MCP tool", () => {
  test("registered on ANNA global scope only, supports partial thinking update, full modelConfig, metadata fields, catalog validation, and WS broadcast", async () => {
    const turnCalls: AgentTurnRequest[] = [];
    const env = await createTestDaemon({
      fixtureHandler: (req) => {
        turnCalls.push(req);
        return okResult("ok", `sid-${turnCalls.length}`);
      },
    });
    stubCatalog(env);

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const repo = await createTestGitRepo(env.tempRoot, "AlphaBot");

      const { project } = await client.call("project.create", {
        name: "AlphaBot",
        rootPath: repo,
        orchestratorCli: "antigravity",
        modelConfig: {
          cli: "antigravity",
          provider: "antigravity",
          modelId: "gemini-4-neon",
          model: "gemini-4-neon",
          thinking: "high",
          context: "200k",
          contextWindow: "200k",
          fast: false,
          fastMode: false,
        },
      });
      const grp = await client.call("botGroup.create", { name: "核心研发", kind: "dev" });

      const anna = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const worker = env.daemon.mcpGateway.issueSessionToken({ roleScope: "sub_agent", projectId: project.id });

      // 1. Registered in ANNA tools/list, NOT in worker (sub_agent) tools/list
      const annaList = (await mcpRequest(env, anna.token, "tools/list")) as {
        result: { tools: Array<{ name: string }> };
      };
      expect(annaList.result.tools.map((t) => t.name)).toContain("anna_update_project");
      const workerList = (await mcpRequest(env, worker.token, "tools/list")) as {
        result: { tools: Array<{ name: string }> };
      };
      expect(workerList.result.tools.map((t) => t.name)).not.toContain("anna_update_project");

      // 2. Partial modelConfig update: ONLY change thinking -> "medium" (keeps CLI, modelId, context, fast)
      client.events.length = 0;
      const partialRes = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: project.id,
        modelConfig: { thinking: "medium" },
      });
      expect(partialRes.isError).toBe(false);
      const partialProj = (partialRes.json as { project: ProjectSummaryDTO }).project;
      expect(partialProj.orchestratorCli).toBe("antigravity");
      expect(partialProj.modelConfig?.cli).toBe("antigravity");
      expect(partialProj.modelConfig?.modelId).toBe("gemini-4-neon");
      expect(partialProj.modelConfig?.thinking).toBe("medium");
      expect(partialProj.modelConfig?.context).toBe("200k");
      expect(partialProj.modelConfig?.fast).toBe(false);

      // Persisted in SQLite
      const dbAfterPartial = env.daemon.repos.projects.getById(project.id)!;
      expect(dbAfterPartial.modelConfig?.modelId).toBe("gemini-4-neon");
      expect(dbAfterPartial.modelConfig?.thinking).toBe("medium");

      // Broadcasted live to connected WS client via `project.updated`
      await waitUntil(() =>
        client.events.some(
          (e) =>
            e.type === "project.updated" &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.id === project.id &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.modelConfig?.thinking === "medium",
        ),
      );

      // Worker spawned on this project immediately inherits the updated thinking level + preserved modelId
      const spawn1 = await mcpCall(env, anna.token, "anna_spawn_worker", {
        projectId: project.id,
        taskTitle: "check model",
        isolationMode: "direct",
      });
      expect(spawn1.isError).toBe(false);
      await waitUntil(() => turnCalls.some((c) => c.env.ANNA_ROLE === "sub_agent"));
      const workerCall1 = turnCalls.find((c) => c.env.ANNA_ROLE === "sub_agent")!;
      expect(workerCall1.cli).toBe("antigravity");
      expect(workerCall1.modelId).toBe("gemini-4-neon");
      expect(workerCall1.thinkingLevel).toBe("medium");

      // 3. Full modelConfig update (cli + modelId + thinking + context + fast), locating by project name
      client.events.length = 0;
      const fullRes = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: "AlphaBot",
        modelConfig: {
          cli: "claude",
          modelId: "claude-opus-4-6",
          thinking: "high",
          context: "1m",
          fast: true,
        },
      });
      expect(fullRes.isError).toBe(false);
      const fullProj = (fullRes.json as { project: ProjectSummaryDTO }).project;
      expect(fullProj.orchestratorCli).toBe("claude");
      expect(fullProj.modelConfig?.cli).toBe("claude");
      expect(fullProj.modelConfig?.provider).toBe("claude");
      expect(fullProj.modelConfig?.modelId).toBe("claude-opus-4-6");
      expect(fullProj.modelConfig?.thinking).toBe("high");
      expect(fullProj.modelConfig?.context).toBe("1m");
      expect(fullProj.modelConfig?.contextWindow).toBe("1m");
      expect(fullProj.modelConfig?.fast).toBe(true);
      expect(fullProj.modelConfig?.fastMode).toBe(true);

      await waitUntil(() =>
        client.events.some(
          (e) =>
            e.type === "project.updated" &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.orchestratorCli === "claude" &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.modelConfig?.modelId === "claude-opus-4-6",
        ),
      );

      // 4. Update name, description, groupId, permissionPolicy locating by handle/slug (with leading @)
      client.events.length = 0;
      const metaRes = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: `@${project.handle}`,
        name: "AlphaBot Prime",
        description: "核心后端服务主控",
        groupId: grp.group.id,
        permissionPolicy: "askOnWrite",
      });
      expect(metaRes.isError).toBe(false);
      const metaProj = (metaRes.json as { project: ProjectSummaryDTO }).project;
      expect(metaProj.name).toBe("AlphaBot Prime");
      expect(metaProj.description).toBe("核心后端服务主控");
      expect(metaProj.groupId).toBe(grp.group.id);
      expect(metaProj.permissionPolicy).toBe("askOnWrite");
      // Existing modelConfig untouched
      expect(metaProj.modelConfig?.modelId).toBe("claude-opus-4-6");

      await waitUntil(() =>
        client.events.some(
          (e) =>
            e.type === "project.updated" &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.name === "AlphaBot Prime" &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.permissionPolicy === "askOnWrite",
        ),
      );

      // Worker turn respects project's permissionPolicy override & updated modelConfig
      const prevCount = turnCalls.length;
      const spawn2 = await mcpCall(env, anna.token, "anna_spawn_worker", {
        projectId: project.id,
        taskTitle: "check permission",
        isolationMode: "worktree",
      });
      expect(spawn2.isError).toBe(false);
      await waitUntil(() => turnCalls.length > prevCount);
      const workerCall2 = turnCalls[turnCalls.length - 1]!;
      expect(workerCall2.cli).toBe("claude");
      expect(workerCall2.modelId).toBe("claude-opus-4-6");
      expect(workerCall2.thinkingLevel).toBe("high");
      expect(workerCall2.permissionMode).toBe("askOnWrite");

      // 5. Switching CLI without specifying modelId clears stale modelId from the previous CLI
      const cliSwitchRes = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: project.id,
        modelConfig: { cli: "codex" },
      });
      expect(cliSwitchRes.isError).toBe(false);
      const switched = (cliSwitchRes.json as { project: ProjectSummaryDTO }).project;
      expect(switched.orchestratorCli).toBe("codex");
      expect(switched.modelConfig?.cli).toBe("codex");
      expect(switched.modelConfig?.modelId).toBeUndefined();
      expect(switched.modelConfig?.model).toBeUndefined();

      // 6. Invalid model rejected against CLI catalog (no DB write, no WS broadcast)
      client.events.length = 0;
      const badModel = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: project.id,
        modelConfig: { cli: "antigravity", modelId: "neon-ultra-9999" },
      });
      expect(badModel.isError).toBe(true);
      expect(badModel.text).toContain("未知模型");
      expect(badModel.text).toContain("gemini-4-neon");
      expect(env.daemon.repos.projects.getById(project.id)!.orchestratorCli).toBe("codex");
      await Bun.sleep(50);
      expect(client.events.filter((e) => e.type === "project.updated").length).toBe(0);

      // 7. Conflicting orchestratorCli vs modelConfig.cli rejected
      const conflictCli = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: project.id,
        orchestratorCli: "claude",
        modelConfig: { cli: "antigravity" },
      });
      expect(conflictCli.isError).toBe(true);
      expect(conflictCli.text).toContain("不一致");

      // 8. Unknown project rejected with NOT_FOUND
      const missingProj = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: "no-such-bot",
        modelConfig: { thinking: "low" },
      });
      expect(missingProj.isError).toBe(true);
      expect(missingProj.text).toContain("PROJECT_NOT_FOUND");

      // 9. Unknown groupId rejected cleanly
      const missingGroup = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: project.id,
        groupId: "nonexistent-group",
      });
      expect(missingGroup.isError).toBe(true);
      expect(missingGroup.text).toContain("未找到分组");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 40_000);
});

describe("T35.2 Tightened user addressing prompt & ANNA tool prompt", () => {
  test("buildUserAddressingDirective, ANNA global prompt, and Project Captain prompt forbid opening replies with userName by default", () => {
    const project = {
      id: "p1",
      name: "Demo",
      rootPath: "C:/demo",
      memoryVersion: 1,
    } as unknown as ProjectRecord;

    const directive = buildUserAddressingDirective("VILLA");
    const annaPrompt = buildAnnaGlobalSystemPrompt({ globalMemory: [], userName: "VILLA" });
    const captainPrompt = buildCaptainSystemPrompt({
      project,
      globalMemory: [],
      projectMemory: [],
      userName: "VILLA",
    });

    for (const text of [directive, annaPrompt, captainPrompt]) {
      expect(text).toContain("默认不要在回复开头喊对方名字，直接切入正题");
      expect(text).toContain("仅在首次打招呼或郑重提醒时，偶尔自然提及「VILLA」");
      expect(text).toContain('By default, do NOT start replies with "VILLA" — jump straight to the point');
      expect(text).toContain("禁止使用「老板」");
    }

    // ANNA global system prompt exposes anna_update_project tool guidance
    expect(annaPrompt).toContain("anna_update_project");
  });
});
