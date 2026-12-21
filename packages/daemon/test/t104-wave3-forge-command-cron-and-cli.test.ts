import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventJournal } from "../src/db/event-journal.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { SchedulerService } from "../src/orchestrator/scheduler.ts";
import { GitForgeService } from "../src/worktree/git-forge.service.ts";
import { runAnnaCli } from "../src/cli/anna-cli.ts";

const tempDirs: string[] = [];

function createTestDb() {
  const dir = mkdtempSync(join(tmpdir(), "anna-t100-"));
  tempDirs.push(dir);
  const sqlite = new AnnaSqlite(join(dir, "anna.db"));
  const repos = createRepositories(sqlite);
  const journal = new EventJournal(sqlite);
  const project = repos.projects.create({
    name: "ForgeProj",
    slug: "forge-proj",
    rootPath: dir,
    defaultBranch: "main",
    integrationBranch: "main",
    logoPath: null,
    orchestratorCli: "antigravity",
    color: "#88C0D0",
  });
  return { dir, sqlite, repos, journal, project };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Wave 3 N-P1-1 & N-P1-2: Lightweight Git Forge, 0-Token Command Cron Lock & Headless anna CLI", () => {
  test("GitForgeService: PR creation, CI rate-limit breaker, external Fork PR security lock & 5-fold safe archive", async () => {
    const { dir, sqlite, repos, project } = createTestDb();
    try {
      let prState = "OPEN";
      let dirty = true;
      let rateLimitOnce = false;
      let ghCalls = 0;

      const forge = new GitForgeService({
        repos,
        runCmd: async (cmd) => {
          const joined = cmd.join(" ");
          if (joined === "git remote get-url origin") {
            return { exitCode: 0, stdout: "https://github.com/demo-org/demo-project.git\n", stderr: "" };
          }
          if (cmd[0] === "gh" && cmd[1] === "pr" && cmd[2] === "create") {
            return { exitCode: 0, stdout: "https://github.com/demo-org/demo-project/pull/42\n", stderr: "" };
          }
          if (cmd[0] === "gh" && cmd[1] === "pr" && cmd[2] === "checks") {
            ghCalls += 1;
            if (rateLimitOnce) {
              return { exitCode: 1, stdout: "", stderr: "HTTP 429 API rate limit exceeded" };
            }
            return {
              exitCode: 0,
              stdout: JSON.stringify([
                { name: "typecheck", state: "SUCCESS", link: "https://ci/1" },
                { name: "unit-tests", state: "SUCCESS", link: "https://ci/2" },
              ]),
              stderr: "",
            };
          }
          if (cmd[0] === "gh" && cmd[1] === "pr" && cmd[2] === "view" && joined.includes("isCrossRepository")) {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                number: 99,
                url: "https://github.com/demo-org/demo-project/pull/99",
                headRefName: "fork-feature",
                isCrossRepository: true,
              }),
              stderr: "",
            };
          }
          if (cmd[0] === "gh" && cmd[1] === "pr" && cmd[2] === "view") {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                state: prState,
                url: "https://github.com/demo-org/demo-project/pull/42",
              }),
              stderr: "",
            };
          }
          if (joined.startsWith("git fetch")) {
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          if (joined === "git status --porcelain") {
            return { exitCode: 0, stdout: dirty ? " M README.md\n" : "", stderr: "" };
          }
          if (joined.startsWith("git rev-list")) {
            return { exitCode: 0, stdout: "0\n", stderr: "" };
          }
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      });

      // 1. Create PR
      const pr = await forge.createPr({
        projectId: project.id,
        title: "feat: wave 3 forge",
        body: "Automated PR",
        headBranch: "wt/wave3",
      });
      expect(pr.provider).toBe("github");
      expect(pr.prNumber).toBe(42);
      expect(pr.url).toContain("/pull/42");

      // 2. External Fork PR checkout MUST lock automation scripts
      const forkCheckout = await forge.checkoutPr({
        projectId: project.id,
        prNumber: 99,
      });
      expect(forkCheckout.isFork).toBe(true);
      expect(forkCheckout.automationLocked).toBe(true);
      expect(forkCheckout.lockReason).toContain("External Fork PR #99");

      // 3. 5-fold Safe Archive Gate
      const sa = repos.subAgents.create({
        projectId: project.id,
        code: "FORGE-1",
        taskTitle: "PR 42",
        taskSpecMd: "Spec",
        worktreePath: dir,
        branch: "wt/wave3",
        baseCommit: "abc",
        portOffset: 100,
        cliDriver: "antigravity",
        status: "waiting",
        rawLogPath: join(dir, "w.jsonl"),
      });

      // Blocked when OPEN + dirty
      const blocked = await forge.safeArchiveMergedPr({
        projectId: project.id,
        subAgentId: sa.id,
        prNumber: 42,
      });
      expect(blocked.archived).toBe(false);
      expect(blocked.checks.prMerged).toBe(false);
      expect(blocked.checks.workingTreeClean).toBe(false);
      expect(blocked.blockedReasons.length).toBe(2);

      // Passes when MERGED + clean
      prState = "MERGED";
      dirty = false;
      const archived = await forge.safeArchiveMergedPr({
        projectId: project.id,
        subAgentId: sa.id,
        prNumber: 42,
        prUrl: "https://github.com/demo-org/demo-project/pull/42",
      });
      expect(archived.archived).toBe(true);
      expect(archived.idempotent).toBe(false);

      // Second call is idempotent
      const idem = await forge.safeArchiveMergedPr({
        projectId: project.id,
        subAgentId: sa.id,
        prNumber: 42,
      });
      expect(idem.archived).toBe(true);
      expect(idem.idempotent).toBe(true);

      // 4. CI status + Rate-Limit Circuit Breaker
      const ciOk = await forge.getCiStatus({ projectId: project.id, prNumber: 42 });
      expect(ciOk.overallState).toBe("success");
      expect(ciOk.checks.length).toBe(2);

      rateLimitOnce = true;
      const callsBefore = ghCalls;
      const ciLimited = await forge.getCiStatus({ projectId: project.id, prNumber: 42 });
      expect(ciLimited.rateLimited).toBe(true);
      expect(ghCalls).toBe(callsBefore + 1);
      // Subsequent call short-circuits without hitting gh again
      const ciShortCircuit = await forge.getCiStatus({ projectId: project.id, prNumber: 42 });
      expect(ciShortCircuit.rateLimited).toBe(true);
      expect(ghCalls).toBe(callsBefore + 1);
    } finally {
      sqlite.close();
    }
  });

  test("0-Token Command Cron Dual Security Lock: blocks MCP writes, holds unapproved & externally mutated commands, runs with 0 LLM tokens", async () => {
    const { sqlite, repos, journal } = createTestDb();
    try {
      let llmDispatchCalls = 0;
      const scheduler = new SchedulerService({
        repos,
        journal,
        dispatchPrompt: async () => {
          llmDispatchCalls += 1;
          return "llm-ran";
        },
      });

      // Lock 1: MCP / Agent caller is STRICTLY forbidden from creating command crons
      expect(() =>
        scheduler.upsert({
          name: "Agent Sneaky Shell",
          triggerKind: "interval",
          intervalMinutes: 60,
          prompt: "run shell",
          kind: "command",
          commandCmd: "echo hacked",
          callerSource: "mcp",
        }),
      ).toThrow(/COMMAND_CRON_FORBIDDEN_FOR_AGENT|strictly forbidden/);

      // Local human creates command cron without immediate approval -> held for confirmation
      const sched = scheduler.upsert({
        name: "Nightly Health Echo",
        triggerKind: "interval",
        intervalMinutes: 60,
        prompt: "zero-token health check",
        kind: "command",
        commandCmd: "echo ANNA_ZERO_TOKEN_OK",
        callerSource: "local_human",
        approveCommand: false,
      });
      expect(sched.kind).toBe("command");
      expect(sched.requiresHumanConfirmation).toBe(true);

      // Running before confirmation is blocked & consumes 0 LLM tokens
      const blockedRun = await scheduler.runNow(sched.id);
      expect(blockedRun.run.status).toBe("error");
      expect(blockedRun.run.outputSummary).toContain("COMMAND_CRON_AWAITING_CONFIRMATION");
      expect(llmDispatchCalls).toBe(0);

      // Human confirms -> executes cleanly with 0 LLM tokens!
      const confirmed = scheduler.confirmCommand(sched.id);
      expect(confirmed.requiresHumanConfirmation).toBe(false);
      expect(confirmed.approvedCommandSha256).toBeTruthy();

      const okRun = await scheduler.runNow(sched.id);
      expect(okRun.run.status).toBe("ok");
      expect(okRun.run.outputSummary).toContain("ANNA_ZERO_TOKEN_OK");
      expect(llmDispatchCalls).toBe(0);

      // Lock 2: Simulate external tampering directly in SQLite -> digest mismatch freezes execution!
      sqlite.db
        .query("UPDATE schedules SET command_cmd = ? WHERE id = ?")
        .run("echo TAMPERED_CMD", sched.id);
      const tamperedRun = await scheduler.runNow(sched.id);
      expect(tamperedRun.run.status).toBe("error");
      expect(tamperedRun.run.outputSummary).toContain("COMMAND_CRON_AWAITING_CONFIRMATION");
      expect(repos.schedules.getById(sched.id)?.requiresHumanConfirmation).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  test("Headless anna CLI (--json) & live version-matched `anna skill get <slug>`", async () => {
    // Offline live skill guide list & get (no daemon needed!)
    const listRes = await runAnnaCli(["skill", "list", "--json"]);
    expect(listRes.exitCode).toBe(0);
    const listParsed = JSON.parse(listRes.stdout) as { version: string; skills: Array<{ slug: string }> };
    expect(listParsed.skills.some((s) => s.slug === "anna-advisor")).toBe(true);
    expect(listParsed.skills.some((s) => s.slug === "anna-bus")).toBe(true);

    const guideRes = await runAnnaCli(["skill", "get", "anna-advisor", "--json"]);
    expect(guideRes.exitCode).toBe(0);
    const guideParsed = JSON.parse(guideRes.stdout) as { slug: string; contentMd: string; stub: boolean };
    expect(guideParsed.slug).toBe("anna-advisor");
    expect(guideParsed.stub).toBe(false);
    expect(guideParsed.contentMd).toContain("Second-Opinion");

    const stubRes = await runAnnaCli(["skill", "get", "anna-bus", "--stub"]);
    expect(stubRes.exitCode).toBe(0);
    expect(stubRes.stdout).toContain("anna skill get anna-bus");

    // RPC-backed subcommands with injectable caller
    const calls: Array<{ method: string; params: unknown }> = [];
    const mockCaller = {
      callRpc: async (method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params });
        return { ok: true, method, params };
      },
    };
    const stRes = await runAnnaCli(["status", "--json"], mockCaller);
    expect(stRes.exitCode).toBe(0);
    expect(JSON.parse(stRes.stdout).method).toBe("system.status");

    const memRes = await runAnnaCli(["memory", "search", "KV-Cache", "--json"], mockCaller);
    expect(memRes.exitCode).toBe(0);
    expect(JSON.parse(memRes.stdout).params).toEqual({ query: "KV-Cache" });

    const ackRes = await runAnnaCli(
      ["bus", "ack", "--delivery", "dlv_1", "--gen", "3", "--json"],
      mockCaller,
    );
    expect(ackRes.exitCode).toBe(0);
    expect(JSON.parse(ackRes.stdout).params).toEqual({ deliveryId: "dlv_1", consumerGeneration: 3 });
  });
});
