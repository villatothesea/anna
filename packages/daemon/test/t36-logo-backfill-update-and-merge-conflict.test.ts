/**
 * T36: Extended project logo auto-detection (`assets/logo/icon.png` etc.) + startup/list backfill,
 * `anna_update_project` MCP `logoPath` support (relative, absolute, validation, empty-string auto re-detect),
 * and MergePipeline merge conflict returning failedStep=2 directly without creating a user decision card.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ProjectSummaryDTO, WorktreeMergeResultDTO } from "@anna/shared";
import { detectProjectLogo } from "../src/config/logo-detector.ts";
import { AnnaDaemon } from "../src/daemon.ts";
import { execGit } from "../src/worktree/git.ts";
import {
  createTempDir,
  createTestDaemon,
  createTestGitRepo,
  TestWsClient,
  waitUntil,
  type TestEnv,
} from "./helpers.ts";

// Minimal valid 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const TINY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>`;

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

function writeBinary(filePath: string, data: Buffer | string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, data);
}

describe("T36.1 Extended project logo detection & priority", () => {
  test("detects assets/logo/icon.png and other extended candidate paths while keeping root logo.svg / icon.png higher priority", () => {
    const tmp = createTempDir("anna-logo-detect-");
    try {
      const cases = [
        "assets/logo/icon.png",
        "assets/logo/icon.svg",
        "assets/logo/logo.svg",
        "assets/logo/logo.png",
        "assets/logo.png",
        "assets/icon.png",
        "assets/icon.svg",
        "assets/logo.svg",
        "public/icon.png",
        "public/logo.svg",
      ];

      for (let i = 0; i < cases.length; i++) {
        const rel = cases[i]!;
        const dir = join(tmp, `proj-${i}`);
        const target = join(dir, rel);
        writeBinary(target, rel.endsWith(".svg") ? TINY_SVG : TINY_PNG);
        expect(detectProjectLogo(dir)).toBe(resolve(target));
      }

      // Root logo.svg & icon.png retain higher priority over assets/logo/icon.png
      const prioritySvgDir = join(tmp, "priority-svg");
      writeBinary(join(prioritySvgDir, "assets/logo/icon.png"), TINY_PNG);
      writeBinary(join(prioritySvgDir, "logo.svg"), TINY_SVG);
      expect(detectProjectLogo(prioritySvgDir)).toBe(resolve(prioritySvgDir, "logo.svg"));

      const priorityPngDir = join(tmp, "priority-png");
      writeBinary(join(priorityPngDir, "assets/logo/icon.png"), TINY_PNG);
      writeBinary(join(priorityPngDir, "icon.png"), TINY_PNG);
      expect(detectProjectLogo(priorityPngDir)).toBe(resolve(priorityPngDir, "icon.png"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("T36.2 Daemon startup & project list auto-backfill for missing logoPath", () => {
  test("backfills existing projects with logoPath=null on daemon startup and persists to SQLite, plus backfills on project.list", async () => {
    const tmp = createTempDir("anna-logo-backfill-");
    const annaHome = join(tmp, ".anna");

    try {
      // Prepare two repos: QuairStage (has assets/logo/icon.png) and EmptyProj (no logo yet)
      const quairStageRepo = await createTestGitRepo(tmp, "QuairStage");
      const quairIcon = join(quairStageRepo, "assets/logo/icon.png");
      writeBinary(quairIcon, TINY_PNG);

      const emptyRepo = await createTestGitRepo(tmp, "EmptyProj");

      // Boot #1: seed legacy projects with logoPath = null directly in DB
      const daemon1 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
      });
      daemon1.start();
      const seededQuair = daemon1.repos.projects.create({
        name: "QuairStage",
        slug: "quairstage",
        rootPath: quairStageRepo,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#88C0D0",
        logoPath: null,
        orchestratorCli: "claude",
      });
      const seededEmpty = daemon1.repos.projects.create({
        name: "EmptyProj",
        slug: "emptyproj",
        rootPath: emptyRepo,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#A3BE8C",
        logoPath: null,
        orchestratorCli: "claude",
      });
      expect(daemon1.repos.projects.getById(seededQuair.id)!.logoPath).toBeNull();
      await daemon1.stop();

      // Boot #2: daemon startup automatically backfills QuairStage's logoPath and persists it
      const daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
      });
      const info = daemon2.start();
      try {
        const persistedQuair = daemon2.repos.projects.getById(seededQuair.id)!;
        expect(persistedQuair.logoPath).toBe(resolve(quairIcon));
        expect(daemon2.repos.projects.getById(seededEmpty.id)!.logoPath).toBeNull();

        const client = await TestWsClient.connect(info.wsUrl, info.token);
        const list1 = await client.call("project.list", {});
        const dtoQuair = list1.projects.find((p) => p.id === seededQuair.id)!;
        expect(dtoQuair.logoPath).toBe(resolve(quairIcon));
        expect(dtoQuair.logoUrl).toBeTruthy();

        const logoHttpRes = await fetch(dtoQuair.logoUrl!);
        expect(logoHttpRes.status).toBe(200);
        expect(logoHttpRes.headers.get("content-type")).toContain("image/png");

        // Now add assets/logo/icon.png to EmptyProj later -> project.list backfills & persists it
        const emptyIcon = join(emptyRepo, "assets/logo/icon.png");
        writeBinary(emptyIcon, TINY_PNG);
        const list2 = await client.call("project.list", {});
        const dtoEmpty = list2.projects.find((p) => p.id === seededEmpty.id)!;
        expect(dtoEmpty.logoPath).toBe(resolve(emptyIcon));
        expect(dtoEmpty.logoUrl).toBeTruthy();
        expect(daemon2.repos.projects.getById(seededEmpty.id)!.logoPath).toBe(resolve(emptyIcon));

        await client.close();
      } finally {
        await daemon2.stop();
      }
    } finally {
      for (let i = 0; i < 5; i++) {
        try {
          rmSync(tmp, { recursive: true, force: true });
          break;
        } catch {
          await Bun.sleep(150);
        }
      }
    }
  }, 25_000);
});

describe("T36.3 anna_update_project MCP logoPath support", () => {
  test("updates logoPath via relative path, absolute path, rejects nonexistent path, and re-detects on empty string with WS broadcast", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const repo = await createTestGitRepo(env.tempRoot, "QuairBeat");
      const autoIcon = join(repo, "assets/logo/icon.png");
      const customRelSvg = join(repo, "brand/custom-mark.svg");
      const externalAbsPng = join(env.tempRoot, "external-brand.png");
      writeBinary(autoIcon, TINY_PNG);
      writeBinary(customRelSvg, TINY_SVG);
      writeBinary(externalAbsPng, TINY_PNG);

      const { project } = await client.call("project.create", {
        name: "QuairBeat",
        rootPath: repo,
      });
      // Auto-detected on create
      expect(project.logoPath).toBe(resolve(autoIcon));

      const anna = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });

      // 1. Explicit relative path inside project
      client.events.length = 0;
      const relRes = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: project.id,
        logoPath: "brand/custom-mark.svg",
      });
      expect(relRes.isError).toBe(false);
      const relProj = (relRes.json as { project: ProjectSummaryDTO }).project;
      expect(relProj.logoPath).toBe(resolve(customRelSvg));
      expect(relProj.logoUrl).toBeTruthy();
      expect(env.daemon.repos.projects.getById(project.id)!.logoPath).toBe(resolve(customRelSvg));

      await waitUntil(() =>
        client.events.some(
          (e) =>
            e.type === "project.updated" &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.id === project.id &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.logoPath === resolve(customRelSvg),
        ),
      );
      const svgRes = await fetch(relProj.logoUrl!);
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get("content-type")).toContain("image/svg+xml");
      expect(await svgRes.text()).toBe(TINY_SVG);

      // 2. Explicit absolute path (outside project root)
      client.events.length = 0;
      const absRes = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: "QuairBeat",
        logoPath: externalAbsPng,
      });
      expect(absRes.isError).toBe(false);
      const absProj = (absRes.json as { project: ProjectSummaryDTO }).project;
      expect(absProj.logoPath).toBe(resolve(externalAbsPng));
      expect(env.daemon.repos.projects.getById(project.id)!.logoPath).toBe(resolve(externalAbsPng));

      await waitUntil(() =>
        client.events.some(
          (e) =>
            e.type === "project.updated" &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.logoPath === resolve(externalAbsPng),
        ),
      );
      const pngRes = await fetch(absProj.logoUrl!);
      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get("content-type")).toContain("image/png");

      // 3. Nonexistent path rejected without DB mutation or WS broadcast
      client.events.length = 0;
      const badPath = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: project.id,
        logoPath: "assets/does-not-exist.png",
      });
      expect(badPath.isError).toBe(true);
      expect(badPath.text).toContain("logoPath");
      expect(env.daemon.repos.projects.getById(project.id)!.logoPath).toBe(resolve(externalAbsPng));
      await Bun.sleep(50);
      expect(client.events.filter((e) => e.type === "project.updated").length).toBe(0);

      // Directory path also rejected
      const dirPath = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: project.id,
        logoPath: "assets",
      });
      expect(dirPath.isError).toBe(true);

      // 4. Empty string triggers automatic re-detection (picks up assets/logo/icon.png again)
      client.events.length = 0;
      const redetectRes = await mcpCall(env, anna.token, "anna_update_project", {
        projectId: project.id,
        logoPath: "",
      });
      expect(redetectRes.isError).toBe(false);
      const redetectProj = (redetectRes.json as { project: ProjectSummaryDTO }).project;
      expect(redetectProj.logoPath).toBe(resolve(autoIcon));
      expect(env.daemon.repos.projects.getById(project.id)!.logoPath).toBe(resolve(autoIcon));

      await waitUntil(() =>
        client.events.some(
          (e) =>
            e.type === "project.updated" &&
            (e.payload.project as ProjectSummaryDTO | undefined)?.logoPath === resolve(autoIcon),
        ),
      );

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});

describe("T36.4 Merge conflict does not create user-facing decision card", () => {
  test("returns merged=false, failedStep=2, errorDetail directly to caller without creating merge_conflict decision card", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "ConflictRepo", {
        "shared.txt": "line-1\nline-2\nline-3\n",
      });

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "ConflictRepo",
        rootPath: repoDir,
      });

      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Modify shared.txt",
        cliDriver: "claude",
      });

      // Sub-agent edits shared.txt in its worktree
      writeFileSync(join(subAgent.worktreePath, "shared.txt"), "line-1\nfrom-subagent\nline-3\n", "utf8");
      await execGit(subAgent.worktreePath, ["add", "shared.txt"]);
      await execGit(subAgent.worktreePath, ["commit", "-m", "subagent edit"]);

      // Main branch makes a conflicting edit on the same line
      writeFileSync(join(repoDir, "shared.txt"), "line-1\nfrom-main-branch\nline-3\n", "utf8");
      await execGit(repoDir, ["add", "shared.txt"]);
      await execGit(repoDir, ["commit", "-m", "main conflicting edit"]);
      const mainHeadBefore = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      // 1. Trigger merge via Captain MCP `anna_trigger_merge`
      client.events.length = 0;
      const captain = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "captain",
        projectId: project.id,
      });
      const mcpMerge = await mcpCall(env, captain.token, "anna_trigger_merge", {
        subAgentId: subAgent.id,
        userConfirmed: true,
      });
      expect(mcpMerge.isError).toBe(false);
      const mergeJson = mcpMerge.json as WorktreeMergeResultDTO;
      expect(mergeJson.merged).toBe(false);
      expect(mergeJson.failedStep).toBe(2);
      expect(mergeJson.errorDetail).toBeTruthy();
      expect(mergeJson.decisionCardId).toBeUndefined();

      // 2. Also verify direct RPC `worktree.merge` behaves identically
      const rpcMerge = await client.call("worktree.merge", { subAgentId: subAgent.id });
      expect(rpcMerge.merged).toBe(false);
      expect(rpcMerge.failedStep).toBe(2);
      expect(rpcMerge.errorDetail).toBeTruthy();
      expect(rpcMerge.decisionCardId).toBeUndefined();

      // Zero pending decision cards created!
      const pending = await client.call("decision.listPending", { projectId: project.id });
      expect(pending.cards).toHaveLength(0);
      expect(env.daemon.repos.decisions.listPending()).toHaveLength(0);
      expect(client.events.filter((e) => e.type === "decision.created")).toHaveLength(0);

      // Step 2 FAIL progress event emitted
      expect(
        client.events.some(
          (e) =>
            e.type === "worktree.mergeProgress" &&
            e.payload.subAgentId === subAgent.id &&
            e.payload.step === 2 &&
            e.payload.state === "FAIL",
        ),
      ).toBe(true);

      // Main branch safely aborted with clean working tree & unchanged HEAD
      const mainHeadAfter = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      expect(mainHeadAfter).toBe(mainHeadBefore);
      const mainStatus = (await execGit(repoDir, ["status", "--porcelain"])).stdout.trim();
      expect(mainStatus).toBe("");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
