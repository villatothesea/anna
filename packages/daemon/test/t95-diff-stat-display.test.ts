import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_DIFF_STAT_DISPLAY,
  cardHasDiffChanges,
  normalizeDiffStatDisplay,
  resolveProjectDiffStats,
  resolveTaskCardDiffAction,
  resolveTaskCardDiffStats,
  resolveWorkerDiffStats,
} from "@anna/shared";
import { execGit } from "../src/worktree/git.ts";
import { getHeadCommit } from "../src/worktree/manager.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T95: Configurable diffStatDisplay (card default / hidden / branch vs main)", () => {
  test("T95.1: shared pure resolvers enforce card default, card net vs branch cumulative, legacy fallback & project aggregation", () => {
    expect(DEFAULT_DIFF_STAT_DISPLAY).toBe("card");
    expect(normalizeDiffStatDisplay(undefined)).toBe("card");
    expect(normalizeDiffStatDisplay("invalid")).toBe("card");
    expect(normalizeDiffStatDisplay("hidden")).toBe("hidden");
    expect(normalizeDiffStatDisplay("card")).toBe("card");
    expect(normalizeDiffStatDisplay("branch")).toBe("branch");

    const cardWithNet = { diffAdd: 120, diffDel: 18, cardDiffAdd: 25, cardDiffDel: 4 };
    expect(resolveTaskCardDiffStats(cardWithNet, "hidden")).toBeNull();
    expect(resolveTaskCardDiffStats(cardWithNet, "card")).toEqual({ add: 25, del: 4 });
    expect(resolveTaskCardDiffStats(cardWithNet, "branch")).toEqual({ add: 120, del: 18 });

    // Brand-new round card on an unmerged branch (net 0/0, branch 100/10) must NOT show previous card's diff in card mode
    const freshCardOnDirtyBranch = { diffAdd: 100, diffDel: 10, cardDiffAdd: 0, cardDiffDel: 0 };
    expect(resolveTaskCardDiffStats(freshCardOnDirtyBranch, "card")).toBeNull();
    expect(resolveTaskCardDiffStats(freshCardOnDirtyBranch, "branch")).toEqual({ add: 100, del: 10 });

    // Legacy card missing cardDiffAdd/cardDiffDel gracefully falls back to diffAdd/diffDel
    const legacyCard = { diffAdd: 42, diffDel: 7, cardDiffAdd: null, cardDiffDel: null };
    expect(resolveTaskCardDiffStats(legacyCard, "hidden")).toBeNull();
    expect(resolveTaskCardDiffStats(legacyCard, "card")).toEqual({ add: 42, del: 7 });
    expect(resolveTaskCardDiffStats(legacyCard, "branch")).toEqual({ add: 42, del: 7 });

    // Worker row resolver
    const worker = { id: "sa-1", status: "review", stats: { add: 120, del: 18 } };
    expect(resolveWorkerDiffStats({ mode: "hidden", worker, activeCard: cardWithNet })).toBeNull();
    expect(resolveWorkerDiffStats({ mode: "card", worker, activeCard: cardWithNet })).toEqual({
      add: 25,
      del: 4,
    });
    expect(resolveWorkerDiffStats({ mode: "branch", worker, activeCard: cardWithNet })).toEqual({
      add: 120,
      del: 18,
    });

    // Project row aggregates all active/unmerged workers and excludes merged/archived slots
    const agents = [
      { id: "sa-1", status: "review", merged: false, stats: { add: 120, del: 18 } },
      { id: "sa-2", status: "running", merged: false, stats: { add: 30, del: 5 } },
      { id: "sa-merged", status: "ok", merged: true, stats: { add: 999, del: 99 } },
      { id: "sa-archived", status: "archived", archivedAt: 123, stats: { add: 500, del: 50 } },
    ];
    expect(resolveProjectDiffStats({ mode: "hidden", agents })).toBeNull();
    expect(resolveProjectDiffStats({ mode: "card", agents })).toEqual({ add: 150, del: 23 });
    expect(resolveProjectDiffStats({ mode: "branch", agents })).toEqual({ add: 150, del: 23 });

    // Merged Diff action slot on C-xxx round cards
    const codeCard = { kind: "code", diffAdd: 120, diffDel: 18, cardDiffAdd: 25, cardDiffDel: 4, changedFiles: ["a.ts"] };
    expect(cardHasDiffChanges(codeCard)).toBe(true);
    expect(resolveTaskCardDiffAction(codeCard, "hidden")).toEqual({ kind: "icon" });
    expect(resolveTaskCardDiffAction(codeCard, "card")).toEqual({ kind: "stats", stats: { add: 25, del: 4 } });
    expect(resolveTaskCardDiffAction(codeCard, "branch")).toEqual({ kind: "stats", stats: { add: 120, del: 18 } });

    const freshUnmergedCodeCard = { kind: "code", diffAdd: 100, diffDel: 10, cardDiffAdd: 0, cardDiffDel: 0 };
    expect(resolveTaskCardDiffAction(freshUnmergedCodeCard, "hidden")).toEqual({ kind: "icon" });
    expect(resolveTaskCardDiffAction(freshUnmergedCodeCard, "card")).toEqual({ kind: "none" });
    expect(resolveTaskCardDiffAction(freshUnmergedCodeCard, "branch")).toEqual({
      kind: "stats",
      stats: { add: 100, del: 10 },
    });

    const nonCodeCard = { kind: "research", diffAdd: 0, diffDel: 0, changedFiles: [] };
    const zeroDiffCard = { kind: "code", diffAdd: 0, diffDel: 0, cardDiffAdd: 0, cardDiffDel: 0, changedFiles: [] };
    expect(cardHasDiffChanges(nonCodeCard)).toBe(false);
    expect(cardHasDiffChanges(zeroDiffCard)).toBe(false);
    expect(resolveTaskCardDiffAction(nonCodeCard, "hidden")).toEqual({ kind: "none" });
    expect(resolveTaskCardDiffAction(nonCodeCard, "card")).toEqual({ kind: "none" });
    expect(resolveTaskCardDiffAction(zeroDiffCard, "hidden")).toEqual({ kind: "none" });
    expect(resolveTaskCardDiffAction(zeroDiffCard, "branch")).toEqual({ kind: "none" });
  });

  test("T95.2: settings.get defaults diffStatDisplay to 'card' and persists updates via settings.update", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const initial = await client.call("settings.get", {});
      expect(initial.settings.diffStatDisplay).toBe("card");

      const toHidden = await client.call("settings.update", { diffStatDisplay: "hidden" });
      expect(toHidden.settings.diffStatDisplay).toBe("hidden");
      expect((await client.call("settings.get", {})).settings.diffStatDisplay).toBe("hidden");

      const toBranch = await client.call("settings.update", { diffStatDisplay: "branch" });
      expect(toBranch.settings.diffStatDisplay).toBe("branch");

      const backCard = await client.call("settings.update", { diffStatDisplay: "card" });
      expect(backCard.settings.diffStatDisplay).toBe("card");
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T95.3: multi-card unmerged worktree captures worktree HEAD as cardBaseCommit and preserves net cardDiff vs branch diff across handoff & rebased merge", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "CardNetDiffRepo");
      const { project } = await client.call("project.create", {
        name: "CardNetDiffRepo",
        rootPath: repoDir,
      });

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "FE-NET",
        taskTitle: "Card 1 work",
        specMd: "Create file1",
        checklist: ["Write file1"],
        autoStart: false,
      });

      const list1 = await client.call("taskCard.list", { projectId: project.id });
      const c1 = list1.cards[0]!;
      expect(c1.code).toBe("C-001");
      expect(c1.cardBaseCommit).toBe(sa.baseCommit);

      // Card 1 commits 4 lines in file1.ts (NOT merged yet!)
      writeFileSync(
        join(sa.worktreePath, "file1.ts"),
        "line1\nline2\nline3\nline4\n",
        "utf8",
      );
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: card 1 adds 4 lines"]);
      const w1Head = await getHeadCommit(sa.worktreePath);

      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa.id,
        summaryMd: "Card 1 ready",
        changedFiles: ["file1.ts"],
        verifyPassed: true,
      });
      const c1Review = (await client.call("taskCard.get", { cardId: c1.id })).card;
      expect(c1Review.diffAdd).toBe(4);
      expect(c1Review.diffDel).toBe(0);
      expect(c1Review.cardDiffAdd).toBe(4);
      expect(c1Review.cardDiffDel).toBe(0);

      // Dispatch Card 2 on the SAME unmerged worktree branch (HEAD is w1Head)
      const projRec = env.daemon.repos.projects.getById(project.id)!;
      const c2 = env.daemon.taskCardService.onWorkerDispatched({
        project: projRec,
        subAgent: env.daemon.repos.subAgents.getById(sa.id)!,
        titleHint: "Card 2 work",
        newRound: true,
      });
      expect(c2.code).toBe("C-002");
      expect(c2.cardBaseCommit).toBe(w1Head);
      expect(c2.cardDiffAdd).toBe(0);
      expect(c2.cardDiffDel).toBe(0);

      // Card 2 modifies file1.ts (removes line4: -1) and adds file2.ts (+2)
      writeFileSync(join(sa.worktreePath, "file1.ts"), "line1\nline2\nline3\n", "utf8");
      writeFileSync(join(sa.worktreePath, "file2.ts"), "alpha\nbeta\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: card 2 net +2 -1"]);

      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa.id,
        summaryMd: "Card 2 ready",
        changedFiles: ["file1.ts", "file2.ts"],
        verifyPassed: true,
      });
      const c2Review = (await client.call("taskCard.get", { cardId: c2.id })).card;
      // Branch total vs main (M0): file1 has 3 lines + file2 has 2 lines = +5 -0
      expect(c2Review.diffAdd).toBe(5);
      expect(c2Review.diffDel).toBe(0);
      // Card 2 net diff vs w1Head: +2 (file2) and -1 (line4 removed from file1)
      expect(c2Review.cardDiffAdd).toBe(2);
      expect(c2Review.cardDiffDel).toBe(1);

      // Advance main independently so mergePipeline must rebase before fast-forward
      writeFileSync(join(repoDir, "upstream.txt"), "main moved forward\n", "utf8");
      await execGit(repoDir, ["add", "."]);
      await execGit(repoDir, ["commit", "-m", "chore: advance main"]);

      const mergeRes = await env.daemon.mergePipeline.executeMerge(sa.id, {
        skipVerify: true,
        keepWarm: true,
      });
      expect(mergeRes.merged).toBe(true);

      const c2Merged = (await client.call("taskCard.get", { cardId: c2.id })).card;
      expect(c2Merged.status).toBe("merged_unreleased");
      // Branch total merged onto main = +5 -0
      expect(c2Merged.diffAdd).toBe(5);
      expect(c2Merged.diffDel).toBe(0);
      // Card 2 net diff preserved across rebase = +2 -1
      expect(c2Merged.cardDiffAdd).toBe(2);
      expect(c2Merged.cardDiffDel).toBe(1);
    } finally {
      client.close();
      await env.cleanup();
    }
  }, 30_000);
});
