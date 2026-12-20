import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AnnaDaemon } from "../src/daemon.ts";
import { ContractFixtureCliDriver } from "../src/harness/driver-factory.ts";
import {
  buildAnnaGlobalSystemPrompt,
  buildSubAgentSystemPrompt,
} from "../src/harness/prompt-builder.ts";
import {
  createTempDir,
  createTestDaemon,
  createTestGitRepo,
  TestWsClient,
  waitUntil,
} from "./helpers.ts";

async function callMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; json: Record<string, unknown> | null }> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
  };
  const text = body.result?.content?.[0]?.text ?? "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { isError: Boolean(body.result?.isError), text, json };
}

describe("T53: Project memory cleanup, repo-docs routing & one-time review Auto-Wake delivery", () => {
  test("T53.1: Worker system prompt excludes project_memory and routes to AGENTS.md / docs/DECISIONS.md / docs/LESSONS.md", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "prompt-clean-repo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "PromptCleanProj",
        rootPath: repoDir,
      });

      const memItem = env.daemon.repos.memory.addProject({
        projectId: project.id,
        versionAdded: 2,
        category: "decision",
        title: "Bloated Legacy Project Memory",
        content: "SECRET_BLOATED_PROJECT_MEMORY_MUST_NOT_INJECT",
        decidedBy: "ANNA",
      });

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-CLEAN",
        taskTitle: "Check prompt hygiene",
        autoStart: false,
      });

      const projectRecord = env.daemon.repos.projects.getById(project.id)!;
      const workerPrompt = buildSubAgentSystemPrompt({
        project: projectRecord,
        subAgent: sa,
        globalMemory: env.daemon.repos.memory.listGlobalActive(),
        projectMemory: [memItem],
        upstreamHandoffs: [],
      });

      expect(workerPrompt).not.toContain("SECRET_BLOATED_PROJECT_MEMORY_MUST_NOT_INJECT");
      expect(workerPrompt).toContain("AGENTS.md");
      expect(workerPrompt).toContain("docs/DECISIONS.md");
      expect(workerPrompt).toContain("docs/LESSONS.md");

      const annaPrompt = buildAnnaGlobalSystemPrompt({
        globalMemory: env.daemon.repos.memory.listGlobalActive(),
      });
      expect(annaPrompt).toContain("AGENTS.md");
      expect(annaPrompt).toContain("docs/DECISIONS.md");
      expect(annaPrompt).toContain("docs/LESSONS.md");

      // Worker MCP `anna_read_context` must NOT dump project_memory rows
      const workerToken = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: project.id,
        subAgentId: sa.id,
      }).token;
      const workerCtx = await callMcpTool(env.httpUrl, workerToken, "anna_read_context", {});
      expect(workerCtx.isError).toBe(false);
      expect(workerCtx.text).not.toContain("SECRET_BLOATED_PROJECT_MEMORY_MUST_NOT_INJECT");
      expect(workerCtx.json?.projectMemory).toEqual([]);
      expect(String(workerCtx.json?.repoDocsGuide ?? "")).toContain("AGENTS.md");

      // ANNA MCP `anna_read_project_context` defaults includeMemory=false
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;
      const defaultCtx = await callMcpTool(env.httpUrl, annaToken, "anna_read_project_context", {
        projectId: project.id,
      });
      expect(defaultCtx.isError).toBe(false);
      expect(defaultCtx.json?.memories).toBeUndefined();
      expect(defaultCtx.text).not.toContain("SECRET_BLOATED_PROJECT_MEMORY_MUST_NOT_INJECT");

      // Explicit legacy opt-in still works
      const legacyCtx = await callMcpTool(env.httpUrl, annaToken, "anna_read_project_context", {
        projectId: project.id,
        includeMemory: true,
      });
      expect(legacyCtx.isError).toBe(false);
      expect(legacyCtx.text).toContain("SECRET_BLOATED_PROJECT_MEMORY_MUST_NOT_INJECT");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T53.2: MergePipeline (archive & keepWarm) never auto-writes to project_memory", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "merge-clean-repo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "MergeCleanProj",
        rootPath: repoDir,
      });

      const memBefore = env.daemon.repos.memory.listProjectActive(project.id).length;
      const verBefore = env.daemon.repos.projects.getById(project.id)!.memoryVersion;

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-MERGE-CLEAN",
        taskTitle: "Add clean feature",
        autoStart: false,
      });
      writeFileSync(join(sa.worktreePath, "clean.txt"), "hello\n", "utf8");

      const res = await env.daemon.mergePipeline.executeMerge(sa.id, {
        skipVerify: true,
        keepWarm: true,
      });
      expect(res.merged).toBe(true);
      expect(env.daemon.repos.memory.listProjectActive(project.id).length).toBe(memBefore);
      expect(env.daemon.repos.projects.getById(project.id)!.memoryVersion).toBe(verBefore);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T53.3: Orphan 10-min reminder removed; review Auto-Wake delivers once and startup recovery only catches up undelivered reviews once", async () => {
    const tempRoot = createTempDir("anna-t53-review-once-");
    const annaHome = join(tempRoot, ".anna");
    let d1: AnnaDaemon | null = null;
    let d2: AnnaDaemon | null = null;
    let d3: AnnaDaemon | null = null;

    try {
      const repoDir = await createTestGitRepo(tempRoot, "review-once-repo");

      // Boot 1: Create two `review` workers:
      // - DELIVERED-1: receives normal Auto-Wake -> `reviewNotifiedAt` persisted
      // - UNDELIVERED-2: enters `review` directly without Auto-Wake delivery -> `reviewNotifiedAt` is null
      d1 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
      });
      d1.commandBus.setAutoWakeDebounceMs(20);
      const boot1Prompts: string[] = [];
      for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
        d1.driverFactory.setDriverOverride(
          cli,
          new ContractFixtureCliDriver(cli, async (req) => {
            boot1Prompts.push(req.prompt);
            return { text: "ok", externalSid: "sid-1", costUsd: 0, exitCode: 0, aborted: false };
          }),
        );
      }
      d1.start();
      // Periodic 10-min orphan review reminder method must not exist
      expect("checkOrphanReviewsNow" in d1.stallDetector).toBe(false);

      const proj = d1.repos.projects.create({
        name: "ReviewOnceProj",
        slug: "review-once-proj",
        rootPath: repoDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#A3BE8C",
        logoPath: null,
        orchestratorCli: "claude",
      });

      const saDelivered = await d1.lifecycleService.spawnSubAgent({
        projectId: proj.id,
        code: "DELIVERED-1",
        taskTitle: "Already delivered review",
        autoStart: false,
      });
      d1.repos.subAgents.update(saDelivered.id, { status: "review", handoffSummaryMd: "Done 1" });
      d1.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: saDelivered.id,
        kind: "handoff",
        summaryMd: "Done 1",
        verifyPassed: true,
      });
      await waitUntil(
        () =>
          boot1Prompts.some((p) => p.includes("DELIVERED-1")) &&
          d1!.repos.subAgents.getById(saDelivered.id)?.reviewNotifiedAt != null,
        5_000,
      );

      const saUndelivered = await d1.lifecycleService.spawnSubAgent({
        projectId: proj.id,
        code: "UNDELIVERED-2",
        taskTitle: "Never delivered before crash",
        autoStart: false,
      });
      d1.repos.subAgents.update(saUndelivered.id, {
        status: "review",
        handoffSummaryMd: "Done 2 before crash",
        verifyPassed: true,
      });
      expect(d1.repos.subAgents.getById(saUndelivered.id)?.reviewNotifiedAt).toBeNull();

      await d1.stop();
      d1 = null;

      // Boot 2: StartupRecovery must notify ONLY UNDELIVERED-2 (not DELIVERED-1) and mark reviewNotifiedAt
      const boot2Prompts: string[] = [];
      d2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
        d2.driverFactory.setDriverOverride(
          cli,
          new ContractFixtureCliDriver(cli, async (req) => {
            boot2Prompts.push(req.prompt);
            return { text: "ok", externalSid: "sid-2", costUsd: 0, exitCode: 0, aborted: false };
          }),
        );
      }
      d2.start();
      const report2 = await d2.waitForStartupRecovery();
      expect(report2?.notifiedOrphanReviews).toEqual([saUndelivered.id]);
      await waitUntil(() => boot2Prompts.length >= 1, 5_000);
      expect(boot2Prompts[0]).toContain("UNDELIVERED-2");
      expect(boot2Prompts[0]).not.toContain("DELIVERED-1");
      expect(d2.repos.subAgents.getById(saUndelivered.id)?.reviewNotifiedAt).not.toBeNull();

      await d2.stop();
      d2 = null;

      // Boot 3: Both are already delivered -> StartupRecovery sends ZERO review catch-up reminders
      const boot3Prompts: string[] = [];
      d3 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
        d3.driverFactory.setDriverOverride(
          cli,
          new ContractFixtureCliDriver(cli, async (req) => {
            boot3Prompts.push(req.prompt);
            return { text: "ok", externalSid: "sid-3", costUsd: 0, exitCode: 0, aborted: false };
          }),
        );
      }
      d3.start();
      const report3 = await d3.waitForStartupRecovery();
      expect(report3?.notifiedOrphanReviews).toEqual([]);
      expect(boot3Prompts.length).toBe(0);
    } finally {
      await d1?.stop();
      await d2?.stop();
      await d3?.stop();
    }
  }, 25_000);

  test("T53.4: Repository four-piece documentation exists and AGENTS.md stays <= 150 lines", () => {
    const repoRoot = resolve(import.meta.dir, "../../..");
    const agentsPath = join(repoRoot, "AGENTS.md");
    const claudePath = join(repoRoot, "CLAUDE.md");
    const decisionsPath = join(repoRoot, "docs", "DECISIONS.md");
    const lessonsPath = join(repoRoot, "docs", "LESSONS.md");

    expect(existsSync(agentsPath)).toBe(true);
    expect(existsSync(claudePath)).toBe(true);
    expect(existsSync(decisionsPath)).toBe(true);
    expect(existsSync(lessonsPath)).toBe(true);

    const agentsContent = readFileSync(agentsPath, "utf8");
    const agentsLineCount = agentsContent.trimEnd().split(/\r?\n/).length;
    expect(agentsLineCount).toBeLessThanOrEqual(150);
    expect(agentsContent).toContain("docs/DECISIONS.md");
    expect(agentsContent).toContain("docs/LESSONS.md");

    expect(readFileSync(claudePath, "utf8").trim()).toBe("@AGENTS.md");
  });
});
