import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { partitionSettledAndArchivedReleases } from "@anna/shared";
import type { ReleaseDTO, TaskCardDTO } from "@anna/shared";
import { EventJournal } from "../src/db/event-journal.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { TaskCardService } from "../src/orchestrator/task-card-service.ts";

function setupHarness() {
  const dir = mkdtempSync(join(tmpdir(), "anna-t81-"));
  const sqlite = new AnnaSqlite(join(dir, "anna.db"));
  const repos = createRepositories(sqlite);
  const journal = new EventJournal(sqlite);
  const svc = new TaskCardService({ repos, journal });

  const project = repos.projects.create({
    name: "T81-Project",
    slug: "t81-project",
    rootPath: dir,
    defaultBranch: "main",
    integrationBranch: "main",
    botKind: "dev",
    color: "#5E81AC",
    logoPath: null,
    orchestratorCli: "claude",
  });
  const subAgent = repos.subAgents.create({
    projectId: project.id,
    code: "BE-WORKER",
    taskTitle: "Backend Worker",
    taskSpecMd: "Backend implementation",
    isolationMode: "worktree",
    branch: "wt/be-worker",
    worktreePath: join(dir, "wt-be"),
    baseCommit: "0000000",
    portOffset: 100,
    cliDriver: "claude",
    status: "running",
    rawLogPath: join(dir, "be.log"),
  });
  const directAgent = repos.subAgents.create({
    projectId: project.id,
    code: "AUDIT-WORKER",
    taskTitle: "Audit Worker",
    taskSpecMd: "Audit task",
    isolationMode: "direct",
    branch: "main",
    worktreePath: dir,
    baseCommit: "0000000",
    portOffset: 200,
    cliDriver: "claude",
    status: "waiting",
    rawLogPath: join(dir, "audit.log"),
  });

  return {
    dir,
    sqlite,
    repos,
    journal,
    svc,
    project,
    subAgent: repos.subAgents.getById(subAgent.id)!,
    directAgent: repos.subAgents.getById(directAgent.id)!,
    cleanup() {
      sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("T81: TaskCard Zombie Auto-Cleanup & Release Residency Partition", () => {
  test("T81.1: newRound archives stale failed/waiting zombies on same slot with superseded note while protecting unmerged review cards", () => {
    const h = setupHarness();
    try {
      const c1 = h.svc.onWorkerSpawned({ project: h.project, subAgent: h.subAgent })!;
      expect(c1.code).toBe("C-001");
      h.repos.taskCards.update(c1.id, { status: "failed", feedbackMd: "CLI crashed" });

      const { seq: seq2, code: code2 } = h.repos.projects.allocateCardSeq(h.project.id);
      const c2 = h.repos.taskCards.create({
        projectId: h.project.id,
        seq: seq2,
        code: code2,
        subAgentId: h.subAgent.id,
        workerCode: h.subAgent.code,
        kind: "code",
        title: "Stale waiting card",
        status: "waiting",
      });

      const { seq: seq3, code: code3 } = h.repos.projects.allocateCardSeq(h.project.id);
      const c3Review = h.repos.taskCards.create({
        projectId: h.project.id,
        seq: seq3,
        code: code3,
        subAgentId: h.subAgent.id,
        workerCode: h.subAgent.code,
        kind: "code",
        title: "Unmerged review with real diff",
        status: "review",
      });
      h.repos.taskCards.update(c3Review.id, {
        diffAdd: 42,
        diffDel: 5,
        changedFiles: ["packages/daemon/src/index.ts"],
      });

      const c4 = h.svc.onWorkerDispatched({
        project: h.project,
        subAgent: h.subAgent,
        newRound: true,
        titleHint: "Fresh Round 4",
      });
      expect(c4.code).toBe("C-004");
      expect(c4.status).toBe("running");
      expect(c4.fromCardId).toBe(c3Review.id);

      // Unrelated task with freshSession: true MUST clear fromCardId to null
      const c5Fresh = h.svc.onWorkerDispatched({
        project: h.project,
        subAgent: h.subAgent,
        freshSession: true,
        titleHint: "Unrelated Fresh Session Task",
      });
      expect(c5Fresh.code).toBe("C-005");
      expect(c5Fresh.fromCardId).toBeNull();

      const c1After = h.repos.taskCards.getById(c1.id)!;
      expect(c1After.status).toBe("archived");
      expect(c1After.feedbackMd).toContain("superseded by C-004");

      const c2After = h.repos.taskCards.getById(c2.id)!;
      expect(c2After.status).toBe("archived");
      expect(c2After.feedbackMd).toContain("superseded by C-004");

      // Unmerged review card with diff MUST be protected
      const c3After = h.repos.taskCards.getById(c3Review.id)!;
      expect(c3After.status).toBe("review");
      expect(c3After.archivedAt).toBeNull();
    } finally {
      h.cleanup();
    }
  });

  test("T81.2: retry reuses existing failed card & merging successor archives failed/blocked fromCardId relay chain", () => {
    const h = setupHarness();
    try {
      const c1 = h.svc.onWorkerSpawned({ project: h.project, subAgent: h.subAgent })!;
      h.repos.taskCards.update(c1.id, { status: "failed" });

      // Same-task retry without newRound/freshSession reuses C-001
      const reused = h.svc.onWorkerDispatched({
        project: h.project,
        subAgent: h.subAgent,
        newRound: false,
        freshSession: false,
      });
      expect(reused.id).toBe(c1.id);
      expect(reused.status).toBe("running");

      // Now simulate relay chain: C-001 (failed) -> C-002 (blocked) -> C-003 (merged)
      h.repos.taskCards.update(c1.id, { status: "failed" });
      const { seq: seq2, code: code2 } = h.repos.projects.allocateCardSeq(h.project.id);
      const c2 = h.repos.taskCards.create({
        projectId: h.project.id,
        seq: seq2,
        code: code2,
        subAgentId: h.subAgent.id,
        workerCode: h.subAgent.code,
        fromCardId: c1.id,
        kind: "code",
        title: "Relay attempt 2",
        status: "blocked",
      });
      const { seq: seq3, code: code3 } = h.repos.projects.allocateCardSeq(h.project.id);
      const c3 = h.repos.taskCards.create({
        projectId: h.project.id,
        seq: seq3,
        code: code3,
        subAgentId: h.subAgent.id,
        workerCode: h.subAgent.code,
        fromCardId: c2.id,
        kind: "code",
        title: "Relay attempt 3",
        status: "review",
      });

      const merged = h.svc.onWorkerMerged({
        project: h.project,
        subAgent: h.subAgent,
        mergedCommit: "abc1234",
        commits: ["abc1234"],
        changedFiles: ["packages/daemon/src/daemon.ts"],
        diffAdd: 10,
        diffDel: 2,
        verifyPassed: true,
      });
      expect(merged?.id).toBe(c3.id);
      expect(merged?.status).toBe("merged_unreleased");

      const c2After = h.repos.taskCards.getById(c2.id)!;
      const c1After = h.repos.taskCards.getById(c1.id)!;
      expect(c2After.status).toBe("archived");
      expect(c2After.feedbackMd).toContain("superseded by C-003");
      expect(c1After.status).toBe("archived");
      expect(c1After.feedbackMd).toContain("superseded by C-003");
    } finally {
      h.cleanup();
    }
  });

  test("T81.3: reconcileZombieCardsOnBoot archives completed waiting non-code cards and stale failed cards behind newer merged cards", () => {
    const h = setupHarness();
    try {
      // 1) Non-code/direct card whose worker is waiting and all checklist items are checked
      const { seq: seq1, code: code1 } = h.repos.projects.allocateCardSeq(h.project.id);
      const nonCodeZombie = h.repos.taskCards.create({
        projectId: h.project.id,
        seq: seq1,
        code: code1,
        subAgentId: h.directAgent.id,
        workerCode: h.directAgent.code,
        kind: "research",
        title: "Completed audit card stuck in waiting",
        status: "waiting",
        items: [{ id: "chk_a", title: "Audit", checked: true, updatedAt: Date.now() }],
      });

      // 2) Stale failed card on BE-WORKER slot behind a newer merged card
      const { seq: seq2, code: code2 } = h.repos.projects.allocateCardSeq(h.project.id);
      const staleFailed = h.repos.taskCards.create({
        projectId: h.project.id,
        seq: seq2,
        code: code2,
        subAgentId: h.subAgent.id,
        workerCode: h.subAgent.code,
        kind: "code",
        title: "Old failed card",
        status: "failed",
      });
      const { seq: seq3, code: code3 } = h.repos.projects.allocateCardSeq(h.project.id);
      const newerMerged = h.repos.taskCards.create({
        projectId: h.project.id,
        seq: seq3,
        code: code3,
        subAgentId: h.subAgent.id,
        workerCode: h.subAgent.code,
        kind: "code",
        title: "Newer merged card",
        status: "merged_unreleased",
      });
      expect(newerMerged.code).toBe("C-003");

      const archivedCount = h.svc.reconcileZombieCardsOnBoot();
      expect(archivedCount).toBe(2);

      expect(h.repos.taskCards.getById(nonCodeZombie.id)!.status).toBe("archived");
      const failedAfter = h.repos.taskCards.getById(staleFailed.id)!;
      expect(failedAfter.status).toBe("archived");
      expect(failedAfter.feedbackMd).toContain("superseded by C-003");
    } finally {
      h.cleanup();
    }
  });

  test("T81.4: partitionSettledAndArchivedReleases keeps latest settled R-xxx resident until next round starts", () => {
    const makeRelease = (code: string, releasedAt: number): ReleaseDTO => ({
      id: `rel_${code}`,
      projectId: "proj_1",
      seq: code === "R-002" ? 2 : 1,
      code,
      status: "released",
      targetCommit: "abc1234",
      prevReleaseCommit: null,
      channels: ["desktop"],
      cardIds: [],
      untrackedCommits: [],
      summaryMd: `Release ${code}`,
      artifacts: [],
      errorMessage: null,
      releasedAt,
      createdAt: releasedAt - 1000,
      updatedAt: releasedAt,
    });
    const makeCard = (overrides: Partial<TaskCardDTO>): TaskCardDTO => ({
      id: "card_1",
      projectId: "proj_1",
      seq: 1,
      code: "C-001",
      subAgentId: "sa_1",
      workerCode: "BE-WORKER",
      fromCardId: null,
      kind: "code",
      title: "Card",
      goalSummary: null,
      items: [],
      status: "released",
      releaseId: "rel_R-002",
      affectedChannels: ["desktop"],
      releasedChannels: [],
      livePhase: null,
      liveSummary: null,
      feedbackMd: null,
      diffAdd: 10,
      diffDel: 2,
      changedFiles: ["a.ts"],
      commits: ["abc"],
      verifyPassed: true,
      branch: "wt/be",
      baseCommit: null,
      headCommit: null,
      mergedCommit: "abc",
      cliDriver: "claude",
      modelId: null,
      thinking: null,
      isolationMode: "worktree",
      allowedPaths: [],
      createdAt: 1000,
      updatedAt: 2000,
      mergedAt: 1500,
      releasedAt: 2000,
      archivedAt: null,
      ...overrides,
    });

    const r1 = makeRelease("R-001", 1000);
    const r2 = makeRelease("R-002", 5000);

    // Case A: Just released R-002, no pending release, no newer active card -> R-002 stays resident, R-001 archived
    const resA = partitionSettledAndArchivedReleases([r1, r2], [makeCard({ status: "released", createdAt: 3000 })]);
    expect(resA.settledResidentReleases.map((r) => r.code)).toEqual(["R-002"]);
    expect(resA.archivedReleases.map((r) => r.code)).toEqual(["R-001"]);

    // Case B: Next round C-002 starts (createdAt > R-002.releasedAt) -> R-002 auto-drops into archive
    const resB = partitionSettledAndArchivedReleases(
      [r1, r2],
      [makeCard({ id: "card_2", code: "C-002", status: "waiting", createdAt: 6000 })],
    );
    expect(resB.settledResidentReleases).toEqual([]);
    expect(resB.archivedReleases.map((r) => r.code)).toEqual(["R-002", "R-001"]);

    // Case C: New merged_unreleased card appears -> R-002 auto-drops into archive
    const resC = partitionSettledAndArchivedReleases(
      [r1, r2],
      [makeCard({ id: "card_3", code: "C-003", status: "merged_unreleased", createdAt: 4000 })],
    );
    expect(resC.settledResidentReleases).toEqual([]);
    expect(resC.archivedReleases.map((r) => r.code)).toEqual(["R-002", "R-001"]);
  });
});
