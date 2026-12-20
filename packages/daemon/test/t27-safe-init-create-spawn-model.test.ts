/**
 * T27: safe git init (never silent on a populated folder → decision card), non-blocking
 * `anna_create_project` with a default model, per-sub-agent model / thinking (validated against the
 * CLI catalog, `anna_list_models`), and user-stopped turns persisted with an honest placeholder.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliSupplyItemDTO } from "@anna/shared";
import type { AgentTurnRequest, AgentTurnResult } from "../src/harness/driver.interface.ts";
import {
  DEFAULT_GITIGNORE,
  GIT_INIT_MAX_FILES,
  isSecretLookingPath,
  previewProjectGitInit,
  safeInitProjectGit,
} from "../src/worktree/manager.ts";
import { execGit } from "../src/worktree/git.ts";
import {
  formatTurnDuration,
  resolveTurnReply,
  summarizeExecutedSteps,
  USER_ABORT_REASON,
} from "../src/orchestrator/chat-queue.ts";
import { buildGitInitDecisionInput, GIT_NOT_READY_MESSAGE } from "../src/orchestrator/git-init-decision.ts";
import {
  createTempDir,
  createTestDaemon,
  createTestGitRepo,
  TestWsClient,
  waitUntil,
  type TestEnv,
} from "./helpers.ts";

function populate(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
}

async function lsFiles(repo: string): Promise<string[]> {
  return (await execGit(repo, ["ls-files"])).stdout.split(/\r?\n/).filter(Boolean);
}

const FAKE_SUPPLY: CliSupplyItemDTO[] = (
  [
    ["antigravity", "Antigravity", [
      { id: "gemini-4-neon", label: "Gemini 4 Neon", thinkingLevels: ["low", "medium", "high", "extra"] },
      { id: "gemini-3-pro", label: "Gemini 3 Pro" },
    ]],
    ["claude", "Claude Code", [{ id: "claude-opus-4-6", label: "Claude Opus 4.6" }]],
    ["codex", "Codex", []],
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
  models: models.map((m) => ({ ...m, thinkingLevels: "thinkingLevels" in m ? [...m.thinkingLevels] : undefined })),
}));

/** Never probes real CLIs: the catalog comes from FAKE_SUPPLY. */
function stubCatalog(env: TestEnv): void {
  (env.daemon.cliRegistry as unknown as { list: () => Promise<CliSupplyItemDTO[]> }).list = async () => FAKE_SUPPLY;
}

async function mcpCall(
  env: TestEnv,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; json: unknown }> {
  const res = await fetch(`${env.httpUrl}/mcp?st=${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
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

function okResult(text: string, sid: string): AgentTurnResult {
  return { text, externalSid: sid, costUsd: 0, exitCode: 0, aborted: false };
}

function waitForAbort(req: AgentTurnRequest): Promise<void> {
  return new Promise((resolve) => {
    if (req.signal?.aborted) return resolve();
    req.signal?.addEventListener("abort", () => resolve(), { once: true });
  });
}

describe("T27.1 safe git init (unit)", () => {
  test("non-git folder: default .gitignore written, node_modules / .env never committed, src committed", async () => {
    const root = createTempDir("anna-t27-init-");
    populate(root, {
      "node_modules/x.js": "module.exports = 1;\n",
      "node_modules/deep/pkg/index.js": "x\n",
      ".env": "SECRET_TOKEN=abc\n",
      ".env.example": "SECRET_TOKEN=\n",
      "src/a.ts": "export const a = 1;\n",
    });
    const preview = await previewProjectGitInit(root);
    expect(existsSync(join(root, ".git"))).toBe(false); // dry run never creates .git
    expect(existsSync(join(root, ".gitignore"))).toBe(false);
    expect(preview.count).toBe(3); // .env.example + src/a.ts + the .gitignore to be written
    expect(preview.secretFiles).toEqual([]);

    const res = await safeInitProjectGit(root);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.createdRepo).toBe(true);
    expect(res.wroteGitignore).toBe(true);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(DEFAULT_GITIGNORE);
    const files = await lsFiles(root);
    expect(files).toContain("src/a.ts");
    expect(files).toContain(".gitignore");
    expect(files).toContain(".env.example");
    expect(files.some((f) => f.startsWith("node_modules"))).toBe(false);
    expect(files).not.toContain(".env");
    expect((await execGit(root, ["log", "--format=%s"])).stdout.trim()).toBe("chore: initial commit (ANNA)");
    expect((await execGit(root, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim()).toBe("main");
    expect(readFileSync(join(root, ".git", "info", "exclude"), "utf8")).toContain(".worktrees/");
  });

  test("an existing .gitignore is never touched", async () => {
    const root = createTempDir("anna-t27-gi-");
    const custom = "# mine\nbuild-cache/\n";
    populate(root, { ".gitignore": custom, "build-cache/big.bin": "x", "lib/b.ts": "export {};\n" });
    const res = await safeInitProjectGit(root);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.wroteGitignore).toBe(false);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(custom);
    const files = await lsFiles(root);
    expect(files.sort()).toEqual([".gitignore", "lib/b.ts"]);
  });

  test("guard: too many files → no commit, no .git, no .gitignore left behind", async () => {
    const root = createTempDir("anna-t27-big-");
    mkdirSync(join(root, "data"), { recursive: true });
    for (let i = 0; i <= GIT_INIT_MAX_FILES; i++) writeFileSync(join(root, "data", `f${i}.txt`), "");
    writeFileSync(join(root, "main.py"), "print(1)\n");
    const preview = await previewProjectGitInit(root);
    expect(preview.overLimit).toBe(true);

    const res = await safeInitProjectGit(root);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("too_many_files");
    expect(res.stagedCount).toBeGreaterThan(GIT_INIT_MAX_FILES);
    expect(res.topLevel[0]).toEqual({ name: "data/", count: GIT_INIT_MAX_FILES + 1 });
    expect(res.sample.length).toBeGreaterThan(0);
    expect(existsSync(join(root, ".git"))).toBe(false);
    expect(existsSync(join(root, ".gitignore"))).toBe(false);
  }, 60_000);

  test("guard: secret-looking files → aborted, nothing committed", async () => {
    const root = createTempDir("anna-t27-secret-");
    populate(root, { "certs/server.pem": "-----BEGIN PRIVATE KEY-----\n", "src/x.ts": "export {};\n" });
    expect(isSecretLookingPath("certs/server.pem")).toBe(true);
    expect(isSecretLookingPath(".env.example")).toBe(false);
    expect(isSecretLookingPath("config/.env.production")).toBe(true);
    const res = await safeInitProjectGit(root);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("secret_files");
    expect(res.secretFiles).toEqual(["certs/server.pem"]);
    expect(existsSync(join(root, ".git"))).toBe(false);
    expect(existsSync(join(root, ".gitignore"))).toBe(false);
  });

  test("an existing repository (with a commit) is left untouched", async () => {
    const parent = createTempDir("anna-t27-existing-");
    const repo = await createTestGitRepo(parent, "Existing", { "node_modules/keep.js": "x" });
    const headBefore = (await execGit(repo, ["rev-parse", "HEAD"])).stdout.trim();
    const res = await safeInitProjectGit(repo);
    expect(res.ok && res.alreadyReady).toBe(true);
    expect((await execGit(repo, ["rev-parse", "HEAD"])).stdout.trim()).toBe(headBefore);
    expect(existsSync(join(repo, ".gitignore"))).toBe(false);
    expect((await execGit(repo, ["rev-list", "--count", "HEAD"])).stdout.trim()).toBe("1");
  });

  test("previewProjectGitInit reports userFileCount=0 (and count=0) when folder has 0 user files", async () => {
    const emptyRoot = createTempDir("anna-t27-empty-preview-");
    const emptyPreview = await previewProjectGitInit(emptyRoot);
    expect(emptyPreview.userFileCount).toBe(0);
    expect(emptyPreview.count).toBe(0);
    expect(emptyPreview.topLevel).toEqual([]);

    const ignoredOnlyRoot = createTempDir("anna-t27-ignored-preview-");
    populate(ignoredOnlyRoot, { "node_modules/pkg/index.js": "export {};\n" });
    const ignoredPreview = await previewProjectGitInit(ignoredOnlyRoot);
    expect(ignoredPreview.userFileCount).toBe(0);
    expect(ignoredPreview.count).toBe(0);
    const cardInput = buildGitInitDecisionInput({
      projectId: "proj_demo",
      rootPath: ignoredOnlyRoot,
      preview: ignoredPreview,
    });
    expect(cardInput.description).toContain("0 个待提交的用户文件");
    expect(cardInput.description).not.toContain("首次提交将包含 1 个文件");
  });

  test("no_head repo without global/local git identity gets repo-local fallback identity and commits cleanly (existing local identity preserved)", async () => {
    const noIdentRepo = createTempDir("anna-t27-nohead-noident-");
    await execGit(noIdentRepo, ["init", "-b", "main"]);
    populate(noIdentRepo, { "README.md": "# hello\n" });

    // Temporarily mask global & system git config so git has ZERO configured user.name/email
    const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
    const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
    process.env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    try {
      const res = await safeInitProjectGit(noIdentRepo);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.createdRepo).toBe(false);
      expect((await execGit(noIdentRepo, ["config", "--local", "user.name"])).stdout.trim()).toBe("ANNA Orchestrator");
      expect((await execGit(noIdentRepo, ["config", "--local", "user.email"])).stdout.trim()).toBe("anna@local.dev");

      // Existing local identity must NEVER be overwritten
      const customIdentRepo = createTempDir("anna-t27-nohead-customident-");
      await execGit(customIdentRepo, ["init", "-b", "main"]);
      await execGit(customIdentRepo, ["config", "user.name", "Demo Custom"]);
      await execGit(customIdentRepo, ["config", "user.email", "demo@example.com"]);
      populate(customIdentRepo, { "index.ts": "export const ok = true;\n" });
      const res2 = await safeInitProjectGit(customIdentRepo);
      expect(res2.ok).toBe(true);
      expect((await execGit(customIdentRepo, ["config", "--local", "user.name"])).stdout.trim()).toBe("Demo Custom");
      expect((await execGit(customIdentRepo, ["config", "--local", "user.email"])).stdout.trim()).toBe("demo@example.com");
    } finally {
      if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
      if (prevNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem;
    }
  });
});

describe("T27.2 project creation never inits a populated folder silently", () => {
  test("non-git dev folder → decision card; spawn fails fast; choosing init initializes; existing repo untouched", async () => {
    const env = await createTestDaemon();
    stubCatalog(env);
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const root = join(env.tempRoot, "PlainFolder");
      populate(root, {
        "node_modules/x.js": "x\n",
        ".env": "TOKEN=1\n",
        "src/a.ts": "export const a = 1;\n",
      });

      const { project } = await client.call("project.create", { name: "PlainFolder", rootPath: root, orchestratorCli: "claude" });
      expect(existsSync(join(root, ".git"))).toBe(false); // NOT initialized silently
      expect(existsSync(join(root, ".gitignore"))).toBe(false);
      const pending = (await client.call("decision.listPending", { projectId: project.id })).cards;
      expect(pending.length).toBe(1);
      const card = pending[0]!;
      expect(card.title).toBe("此目录不是 Git 仓库");
      expect(card.description).toContain("首次提交将包含 2 个文件");
      expect(card.description).toContain("src/");
      expect(card.description).not.toContain("项目主控");
      expect(card.options.map((o) => o.label)).toEqual(["初始化 Git（写入 .gitignore 并提交）", "暂不初始化"]);
      expect(card.options.every((o) => !o.sub.includes("主控"))).toBe(true);
      const decisionChatMsg = env.daemon.repos.messages
        .listHistory({ channel: "anna" })
        .messages.find((m) => m.decisionId === card.id && m.senderKind === "decision");
      expect(decisionChatMsg?.senderName).toBe("SYSTEM · PlainFolder");

      // Spawning fails fast with a clear message (RPC and the captain's MCP tool), no duplicate card
      await expect(
        client.call("subagent.spawn", { projectId: project.id, taskTitle: "x", cliDriver: "claude" }),
      ).rejects.toThrow(/项目尚未初始化 Git/);
      const captain = env.daemon.mcpGateway.issueSessionToken({ roleScope: "captain", projectId: project.id });
      const spawnTry = await mcpCall(env, captain.token, "anna_spawn_subagent", { role: "WORKER", taskTitle: "x" });
      expect(spawnTry.isError).toBe(true);
      expect(spawnTry.text).toContain(GIT_NOT_READY_MESSAGE);
      await expect(
        client.call("arena.fanout", { projectId: project.id, title: "race", cliDrivers: ["claude", "codex"] }),
      ).rejects.toThrow(/项目尚未初始化 Git/);
      expect(env.daemon.repos.arenas.listByProject(project.id).length).toBe(0);
      await Bun.sleep(100);
      expect((await client.call("decision.listPending", { projectId: project.id })).cards.length).toBe(1);

      // The user picks 「初始化 Git」 → safe init runs and reports back to channel='anna' (two-tier)
      await client.call("decision.resolve", { decisionId: card.id, optionId: "git_init_confirm", resolvedFromChannel: "anna" });
      await waitUntil(() =>
        env.daemon.repos.messages
          .listHistory({ channel: "anna" })
          .messages.some((m) => m.projectId === project.id && m.senderKind === "system" && m.contentMd.startsWith("Git 已初始化")),
      15_000);
      const files = await lsFiles(root);
      expect(files.sort()).toEqual([".gitignore", "src/a.ts"]);
      const { subAgent } = await client.call("subagent.spawn", { projectId: project.id, taskTitle: "now ok", cliDriver: "claude" });
      expect(subAgent.worktreePath).toContain(".worktrees");

      // An existing repository: no card, no .gitignore, history untouched
      const repo = await createTestGitRepo(env.tempRoot, "RealRepo");
      const headBefore = (await execGit(repo, ["rev-parse", "HEAD"])).stdout.trim();
      const real = await client.call("project.create", { name: "RealRepo", rootPath: repo });
      expect((await client.call("decision.listPending", { projectId: real.project.id })).cards.length).toBe(0);
      expect(existsSync(join(repo, ".gitignore"))).toBe(false);
      expect((await execGit(repo, ["rev-parse", "HEAD"])).stdout.trim()).toBe(headBefore);

      // Daily / non-code project on a populated non-git folder: skips Git init check & never raises a decision card
      const writingRoot = join(env.tempRoot, "PersonalWriting");
      populate(writingRoot, {
        "drafts/chapter1.md": "# Chapter 1\n",
      });
      const dailyRes = await client.call("project.create", {
        name: "PersonalWriting",
        rootPath: writingRoot,
        botKind: "daily",
        orchestratorCli: "claude",
      });
      expect(dailyRes.project.botKind).toBe("daily");
      expect(existsSync(join(writingRoot, ".git"))).toBe(false);
      expect((await client.call("decision.listPending", { projectId: dailyRes.project.id })).cards.length).toBe(0);

      // Guard abort through the card: secret file → red system message, still no .git
      const secretRoot = join(env.tempRoot, "SecretFolder");
      populate(secretRoot, { "keys/deploy.pem": "-----BEGIN-----\n", "app.py": "print(1)\n" });
      const sec = await client.call("project.create", { name: "SecretFolder", rootPath: secretRoot, orchestratorCli: "claude" });
      const secCard = (await client.call("decision.listPending", { projectId: sec.project.id })).cards[0]!;
      expect(secCard.description).toContain("keys/deploy.pem");
      await client.call("decision.resolve", { decisionId: secCard.id, optionId: "git_init_confirm", resolvedFromChannel: "anna" });
      await waitUntil(() =>
        env.daemon.repos.messages
          .listHistory({ channel: "anna" })
          .messages.some((m) => m.projectId === sec.project.id && m.senderKind === "system" && m.contentMd.startsWith("Git 初始化已中止")),
      15_000);
      const abortMsg = env.daemon.repos.messages
        .listHistory({ channel: "anna" })
        .messages.find((m) => m.projectId === sec.project.id && m.contentMd.startsWith("Git 初始化已中止"))!;
      expect(abortMsg.tone).toBe("red");
      expect(abortMsg.contentMd).toContain("keys/deploy.pem");
      expect(existsSync(join(secretRoot, ".git"))).toBe(false);

      // An EMPTY new folder has nothing of the user's to commit → safely initialized right away
      const fresh = join(env.tempRoot, "BrandNew");
      const created = await client.call("project.create", { name: "BrandNew", rootPath: fresh });
      expect((await client.call("decision.listPending", { projectId: created.project.id })).cards.length).toBe(0);
      expect((await lsFiles(fresh)).sort()).toEqual([".gitignore"]);

      // An EMPTY `no_head` folder (`.git` already exists via `git init`, 0 commits, 0 user files) → ALSO initialized silently without raising a decision card!
      const noHeadEmpty = join(env.tempRoot, "NoHeadEmpty");
      mkdirSync(noHeadEmpty, { recursive: true });
      await execGit(noHeadEmpty, ["init", "-b", "main"]);
      const anna = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const createdNoHead = await mcpCall(env, anna.token, "anna_create_project", {
        name: "NoHeadEmpty",
        rootPath: noHeadEmpty,
      });
      expect(createdNoHead.isError).toBe(false);
      const noHeadOut = createdNoHead.json as { ok: boolean; project: { id: string }; git: { status: string } };
      expect(noHeadOut.ok).toBe(true);
      expect(noHeadOut.git.status).toBe("initialized");
      expect((await client.call("decision.listPending", { projectId: noHeadOut.project.id })).cards.length).toBe(0);
      expect((await execGit(noHeadEmpty, ["rev-list", "--count", "HEAD"])).stdout.trim()).toBe("1");

      // MCP `anna_resolve_decision` synchronously awaits `handleGitInitDecision` and returns real result;
      // immediate `anna_spawn_worker` succeeds with zero race condition and zero duplicate card!
      const raceFolder = join(env.tempRoot, "RaceFolder");
      populate(raceFolder, { "src/app.ts": "export const app = 1;\n" });
      const createdRace = await mcpCall(env, anna.token, "anna_create_project", {
        name: "RaceFolder",
        rootPath: raceFolder,
      });
      expect(createdRace.isError).toBe(false);
      const raceProjId = (createdRace.json as { project: { id: string } }).project.id;
      const raceCards = (await client.call("decision.listPending", { projectId: raceProjId })).cards;
      expect(raceCards.length).toBe(1);

      const resolvedMcp = await mcpCall(env, anna.token, "anna_resolve_decision", {
        decisionId: raceCards[0]!.id,
        optionId: "git_init_confirm",
      });
      expect(resolvedMcp.isError).toBe(false);
      const resolvedJson = resolvedMcp.json as {
        status: string;
        gitInit?: { ok: boolean; action: string; defaultBranch?: string; headCommit?: string };
      };
      expect(resolvedJson.status).toBe("resolved");
      expect(resolvedJson.gitInit?.ok).toBe(true);
      expect(resolvedJson.gitInit?.action).toBe("initialized");
      expect(resolvedJson.gitInit?.headCommit).toBeTruthy();

      // Immediately spawn worker with ZERO sleep — must NOT hit GIT_NOT_READY_MESSAGE or raise duplicate card!
      const spawnedAfterResolve = await mcpCall(env, anna.token, "anna_spawn_worker", {
        projectId: raceProjId,
        taskTitle: "immediate spawn after resolve",
      });
      expect(spawnedAfterResolve.isError).toBe(false);
      expect((await client.call("decision.listPending", { projectId: raceProjId })).cards.length).toBe(0);

      // MCP `anna_resolve_decision` surfaces real failure reason when `git_init_confirm` aborts (e.g. secret file)
      const failFolder = join(env.tempRoot, "FailResolveFolder");
      populate(failFolder, { "keys/prod.pem": "-----BEGIN PRIVATE KEY-----\n", "index.ts": "export {};\n" });
      const createdFail = await mcpCall(env, anna.token, "anna_create_project", {
        name: "FailResolveFolder",
        rootPath: failFolder,
      });
      const failProjId = (createdFail.json as { project: { id: string } }).project.id;
      const failCards = (await client.call("decision.listPending", { projectId: failProjId })).cards;
      expect(failCards.length).toBe(1);
      const failResolved = await mcpCall(env, anna.token, "anna_resolve_decision", {
        decisionId: failCards[0]!.id,
        optionId: "git_init_confirm",
      });
      expect(failResolved.isError).toBe(false);
      const failJson = failResolved.json as {
        status: string;
        gitInit?: { ok: boolean; action: string; reason?: string; message?: string };
      };
      expect(failJson.status).toBe("resolved");
      expect(failJson.gitInit?.ok).toBe(false);
      expect(failJson.gitInit?.action).toBe("failed");
      expect(failJson.gitInit?.reason).toBe("secret_files");
      expect(failJson.gitInit?.message).toContain("prod.pem");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 60_000);
});

describe("T27.3 anna_create_project / anna_spawn_subagent / anna_list_models", () => {
  test("create_project returns immediately without spawning a hidden captain turn and persists the default Worker model", async () => {
    const calls: AgentTurnRequest[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        calls.push(req);
        return okResult(`done: ${req.prompt.slice(0, 40)}`, `sid-${calls.length}`);
      },
    });
    stubCatalog(env);
    try {
      const repo = await createTestGitRepo(env.tempRoot, "NeonBot");
      const anna = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });

      const models = await mcpCall(env, anna.token, "anna_list_models", { cli: "antigravity" });
      expect(models.isError).toBe(false);
      const catalog = models.json as { clis: Array<{ cli: string; models: Array<{ id: string }> }> };
      expect(catalog.clis.map((c) => c.cli)).toEqual(["antigravity"]);
      expect(catalog.clis[0]!.models.map((m) => m.id)).toEqual(["gemini-4-neon", "gemini-3-pro"]);

      const created = await mcpCall(env, anna.token, "anna_create_project", {
        name: "NeonBot",
        rootPath: repo,
        modelConfig: { cli: "antigravity", modelId: "gemini-4-neon-med" }, // "neon-med" → id + thinking
      });
      expect(created.isError).toBe(false);
      const out = created.json as {
        ok: boolean;
        project: { id: string; orchestratorCli: string; modelConfig: unknown };
        git: { status: string };
      };
      expect(out.ok).toBe(true);
      expect(out.git.status).toBe("ready");
      expect(out.project.orchestratorCli).toBe("antigravity");
      expect(out.project.modelConfig).toEqual({ cli: "antigravity", modelId: "gemini-4-neon", thinking: "medium" });
      expect(env.daemon.repos.projects.getById(out.project.id)!.modelConfig).toEqual({
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "medium",
      });
      // Two-tier: creating a project must NOT silently launch a captain turn
      await Bun.sleep(100);
      expect(calls.some((c) => c.processGuardKey === `project:${out.project.id}`)).toBe(false);

      // Spawning a Worker via ANNA inherits the project's default Worker model (antigravity / gemini-4-neon / medium)
      const spawned = await mcpCall(env, anna.token, "anna_spawn_worker", {
        projectId: out.project.id,
        taskTitle: "梳理项目结构并给出第一步计划",
      });
      expect(spawned.isError).toBe(false);
      await waitUntil(() => calls.some((c) => c.env.ANNA_ROLE === "sub_agent"));
      const workerReq = calls.find((c) => c.env.ANNA_ROLE === "sub_agent")!;
      expect(workerReq.modelId).toBe("gemini-4-neon");
      expect(workerReq.thinkingLevel).toBe("medium");

      // Unknown model → tool error listing the valid ids, no project created
      const bad = await mcpCall(env, anna.token, "anna_create_project", {
        name: "BadModel",
        rootPath: join(env.tempRoot, "BadModel"),
        modelConfig: { cli: "antigravity", modelId: "neon-ultra-9000" },
      });
      expect(bad.isError).toBe(true);
      expect(bad.text).toContain("gemini-4-neon");
      expect(env.daemon.repos.projects.getByIdOrName("BadModel")).toBeNull();
    } finally {
      await env.cleanup();
    }
  }, 40_000);

  test("spawn_subagent: modelId / thinking persisted and sent to the turn; default CLI = bot CLI; unknown ids rejected", async () => {
    const calls: AgentTurnRequest[] = [];
    const env = await createTestDaemon({
      fixtureHandler: (req) => {
        calls.push(req);
        return okResult("ok", `sid-${calls.length}`);
      },
    });
    stubCatalog(env);
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const repo = await createTestGitRepo(env.tempRoot, "SpawnRepo");
      const { project } = await client.call("project.create", {
        name: "SpawnRepo",
        rootPath: repo,
        modelConfig: { cli: "antigravity", modelId: "gemini-3-pro", thinking: "low" },
      });
      const captain = env.daemon.mcpGateway.issueSessionToken({ roleScope: "captain", projectId: project.id });

      const listed = await mcpCall(env, captain.token, "anna_list_models", {});
      expect(listed.isError).toBe(false);
      expect((listed.json as { clis: Array<{ cli: string }> }).clis.map((c) => c.cli)).toContain("claude");

      // "a worker with neon high" → explicit modelId + thinking, no cliDriver (bot CLI)
      const spawned = await mcpCall(env, captain.token, "anna_spawn_subagent", {
        taskTitle: "neon high worker",
        modelId: "gemini-4-neon",
        thinking: "high",
      });
      expect(spawned.isError).toBe(false);
      const sa = spawned.json as { id: string; cliDriver: string; modelId: string; thinking: string };
      expect(sa.cliDriver).toBe("antigravity");
      expect(sa.modelId).toBe("gemini-4-neon");
      expect(sa.thinking).toBe("high");
      const row = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(row.modelId).toBe("gemini-4-neon");
      expect(row.thinking).toBe("high");
      await waitUntil(() => calls.some((c) => c.processGuardKey === sa.id));
      const req = calls.find((c) => c.processGuardKey === sa.id)!;
      expect(req.cli).toBe("antigravity");
      expect(req.modelId).toBe("gemini-4-neon");
      expect(req.thinkingLevel).toBe("high");

      // thinking alone → inherits the bot's model (same CLI)
      const thinkOnly = await mcpCall(env, captain.token, "anna_spawn_subagent", {
        taskTitle: "thinking only",
        thinking: "extra",
      });
      expect(thinkOnly.isError).toBe(false);
      const sa2 = thinkOnly.json as { id: string; modelId: string | null; thinking: string };
      expect(sa2.modelId).toBeNull();
      expect(sa2.thinking).toBe("extra");
      await waitUntil(() => calls.some((c) => c.processGuardKey === sa2.id));
      const req2 = calls.find((c) => c.processGuardKey === sa2.id)!;
      expect(req2.modelId).toBe("gemini-3-pro");
      expect(req2.thinkingLevel).toBe("extra");

      // Unknown id → tool error with the valid list; nothing spawned
      const before = env.daemon.repos.subAgents.list({ projectId: project.id }).length;
      const bad = await mcpCall(env, captain.token, "anna_spawn_subagent", {
        taskTitle: "bad model",
        modelId: "neon-xl",
      });
      expect(bad.isError).toBe(true);
      expect(bad.text).toContain("未知模型");
      expect(bad.text).toContain("gemini-4-neon");
      expect(bad.text).toContain("gemini-3-pro");
      expect(env.daemon.repos.subAgents.list({ projectId: project.id }).length).toBe(before);

      // Another CLI's model id on an explicit CLI is validated against THAT CLI's catalog
      const claudeWorker = await mcpCall(env, captain.token, "anna_spawn_subagent", {
        taskTitle: "claude reviewer",
        cliDriver: "claude",
        modelId: "Claude Opus 4.6", // label accepted → canonical id
      });
      expect(claudeWorker.isError).toBe(false);
      expect((claudeWorker.json as { modelId: string }).modelId).toBe("claude-opus-4-6");

      // RPC subagent.spawn (desktop) accepts the same additive params
      const viaRpc = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "rpc worker",
        modelId: "gemini-4-neon",
        thinking: "medium",
      });
      expect(viaRpc.subAgent.modelId).toBe("gemini-4-neon");
      expect(viaRpc.subAgent.thinking).toBe("medium");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 40_000);
});

describe("T27.4 user-stopped turns", () => {
  test("helpers: step summary + duration", () => {
    expect(formatTurnDuration(45_000)).toBe("45s");
    expect(formatTurnDuration(192_000)).toBe("3m12s");
    expect(formatTurnDuration(3_720_000)).toBe("1h02m");
    const steps = [
      { kind: "thought" as const, title: "Thinking" },
      { kind: "tool" as const, title: "Read: a.ts", toolName: "Read" },
      { kind: "tool" as const, title: "Read: b.ts", toolName: "Read" },
      { kind: "tool" as const, title: "Shell: ls", toolName: "shell" },
      { kind: "tool" as const, title: "anna_list_projects_overview", toolName: "anna_list_projects_overview" },
      { kind: "info" as const, title: "Plan" },
    ];
    expect(summarizeExecutedSteps(steps)).toBe("已执行 5 步：读取 2 个文件、运行 1 条命令、调用 1 个工具、思考 1 次。");
    expect(summarizeExecutedSteps([])).toBe("尚未执行任何步骤。");
    const ctrl = new AbortController();
    ctrl.abort(USER_ABORT_REASON);
    const r = resolveTurnReply({ text: "", signal: ctrl.signal, meta: null, steps, doneFallback: "(done)", durationMs: 192_000 });
    expect(r.interrupted).toBe("user");
    expect(r.text).toBe("（已中断：用户停止 · 用时 3m12s）\n已执行 5 步：读取 2 个文件、运行 1 条命令、调用 1 个工具、思考 1 次。");
    expect(r.meta).toEqual({ interrupted: "user", interruptedAfterMs: 192_000 });
    // A plain abort (e.g. breaker / discard) is not labelled as a user stop
    const plain = new AbortController();
    plain.abort();
    expect(resolveTurnReply({ text: "", signal: plain.signal, meta: null, steps, doneFallback: "(done)" }).interrupted).toBeNull();
  });

  test("ANNA / sub-agent stopped by the user: meta.interrupted = user, placeholder + step summary", async () => {
    let annaTurnNum = 0;
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        req.onEvent({ type: "session_id", sessionId: `sid-${req.processGuardKey}` });
        if (req.processGuardKey === "anna:global") {
          annaTurnNum += 1;
          if (annaTurnNum === 1) {
            const t0 = Date.now();
            req.onEvent({ type: "trace", item: { id: `${req.processGuardKey}-th`, ts: t0, kind: "thought", title: "Thinking", detail: "plan" } });
            req.onEvent({ type: "trace", item: { id: `${req.processGuardKey}-r1`, ts: t0, kind: "tool", title: "Read: a.ts", toolName: "Read", status: "ok" } });
            req.onEvent({ type: "trace", item: { id: `${req.processGuardKey}-r2`, ts: t0, kind: "tool", title: "Read: b.ts", toolName: "Read", status: "ok" } });
            req.onEvent({ type: "trace", item: { id: `${req.processGuardKey}-sh`, ts: t0, kind: "tool", title: "Shell: bun test", toolName: "shell", status: "running" } });
            await waitForAbort(req);
            return { text: "", externalSid: "sid-anna", costUsd: 0, exitCode: 130, aborted: true };
          }
          req.onEvent({ type: "delta", text: "部分回复：先看了 App-Core" });
          await waitForAbort(req);
          return { text: "部分回复：先看了 App-Core", externalSid: "sid-anna", costUsd: 0, exitCode: 130, aborted: true };
        }
        const t0 = Date.now();
        req.onEvent({ type: "trace", item: { id: `${req.processGuardKey}-th`, ts: t0, kind: "thought", title: "Thinking", detail: "plan" } });
        req.onEvent({ type: "trace", item: { id: `${req.processGuardKey}-r1`, ts: t0, kind: "tool", title: "Read: a.ts", toolName: "Read", status: "ok" } });
        req.onEvent({ type: "trace", item: { id: `${req.processGuardKey}-r2`, ts: t0, kind: "tool", title: "Read: b.ts", toolName: "Read", status: "ok" } });
        req.onEvent({ type: "trace", item: { id: `${req.processGuardKey}-sh`, ts: t0, kind: "tool", title: "Shell: bun test", toolName: "shell", status: "running" } });
        await waitForAbort(req);
        return { text: "", externalSid: "sid-x", costUsd: 0, exitCode: 130, aborted: true };
      },
    });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const repo = await createTestGitRepo(env.tempRoot, "StopRepo");
      const { project } = await client.call("project.create", { name: "StopRepo", rootPath: repo, orchestratorCli: "claude" });

      // Redirected project turn (runs on anna:global): no text → placeholder with duration + step summary
      await client.call("chat.send", { channel: "project", projectId: project.id, text: "分析一下" });
      await waitUntil(() => env.daemon.commandBus.isConversationBusy("anna:global"));
      await Bun.sleep(50);
      expect((await client.call("chat.abort", { channel: "project", projectId: project.id })).aborted).toBe(true);
      await waitUntil(() =>
        env.daemon.repos.messages.listHistory({ channel: "anna" }).messages.some((m) => m.senderKind === "anna"),
      );
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy("anna:global"));
      const firstAnna = env.daemon.repos.messages
        .listHistory({ channel: "anna" })
        .messages.find((m) => m.senderKind === "anna")!;
      expect(firstAnna.meta?.interrupted).toBe("user");
      expect(typeof firstAnna.meta?.interruptedAfterMs).toBe("number");
      expect(firstAnna.contentMd).toMatch(/^（已中断：用户停止 · 用时 \d+s）\n/);
      expect(firstAnna.contentMd).toContain("已执行 4 步：读取 2 个文件、运行 1 条命令、思考 1 次。");
      expect(firstAnna.contentMd).not.toContain("已完成本轮");

      // ANNA: partial text kept as-is, marked interrupted by the user
      await client.call("chat.send", { channel: "anna", text: "汇总进度" });
      await waitUntil(() => env.daemon.commandBus.isConversationBusy("anna:global"));
      await Bun.sleep(50);
      await client.call("chat.abort", { channel: "anna" });
      await waitUntil(() => env.daemon.repos.messages.listHistory({ channel: "anna" }).messages.filter((m) => m.senderKind === "anna").length >= 2);
      const annaMsg = env.daemon.repos.messages.listHistory({ channel: "anna" }).messages.filter((m) => m.senderKind === "anna")[1]!;
      expect(annaMsg.contentMd).toBe("部分回复：先看了 App-Core");
      expect(annaMsg.meta?.interrupted).toBe("user");

      // Sub-agent paused by the user
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "long task",
        cliDriver: "claude",
        autoStart: true,
      });
      await waitUntil(() => env.daemon.repos.subAgents.getById(subAgent.id)!.status === "running");
      await Bun.sleep(50);
      await client.call("subagent.control", { subAgentId: subAgent.id, action: "pause" });
      await waitUntil(() =>
        env.daemon.repos.messages.listHistory({ channel: "sub_agent", subAgentId: subAgent.id }).messages.some((m) => m.senderKind === "worker"),
      );
      const worker = env.daemon.repos.messages
        .listHistory({ channel: "sub_agent", subAgentId: subAgent.id })
        .messages.find((m) => m.senderKind === "worker")!;
      expect(worker.meta?.interrupted).toBe("user");
      expect(worker.contentMd).toContain("（已中断：用户停止 · 用时");
      expect(worker.contentMd).toContain("已执行 4 步");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 40_000);
});
