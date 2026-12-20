import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BRIEFING_CODE_RE,
  compareBriefingCodes,
  compareFixed3Codes,
  extractBriefingCodes,
  FIXED3_ALPHABET,
  FIXED3_CODE_RE,
  FIXED3_LETTERS,
  FIXED3_MAX_SEQ,
  FIXED3_MIN_SEQ,
  formatBriefingCode,
  formatFixed3Code,
  formatReleaseCode,
  formatTaskCardCode,
  isValidBriefingCode,
  isValidFixed3Code,
  parseBriefingCode,
  parseChecklistIdsFromCommitSubject,
  parseFixed3Code,
  parseReleaseCode,
  parseTaskCardCode,
  RELEASE_CODE_RE,
  TASK_CARD_CODE_RE,
} from "@anna/shared";
import { EventJournal } from "../src/db/event-journal.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { ReleaseService } from "../src/orchestrator/release-service.ts";
import { backfillChecklistCommitShas, TaskCardService } from "../src/orchestrator/task-card-service.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTestGitRepo } from "./helpers.ts";

describe("T93: Briefing V2 Fixed-3 Alphanumeric Numbering (C-xxx / R-xxx)", () => {
  test("T93.1: boundary values across all 3 tiers encode & decode reversibly", () => {
    const cases: Array<[number, string]> = [
      [1, "001"],
      [47, "047"],
      [999, "999"],
      [1000, "A00"],
      [1099, "A99"],
      [1100, "B00"],
      [1799, "H99"],
      [1800, "J00"], // skips I
      [1999, "K99"],
      [2000, "M00"], // skips L
      [2199, "N99"],
      [2200, "P00"], // skips O
      [2699, "T99"],
      [2700, "V00"], // skips U
      [3199, "Z99"],
      [3200, "00A"],
      [3221, "00Z"],
      [3222, "01A"],
      [3419, "09Z"],
      [3420, "0A0"],
      [4123, "0ZZ"],
      [4124, "10A"],
      [32767, "ZZZ"],
    ];

    for (const [seq, expected] of cases) {
      const encoded = formatFixed3Code(seq);
      expect(encoded).toBe(expected);
      expect(encoded.length).toBe(3);
      expect(parseFixed3Code(encoded)).toBe(seq);
      expect(parseFixed3Code(encoded.toLowerCase())).toBe(seq);
      expect(isValidFixed3Code(encoded)).toBe(true);

      const cardCode = formatTaskCardCode(seq);
      const releaseCode = formatReleaseCode(seq);
      expect(cardCode).toBe(`C-${expected}`);
      expect(releaseCode).toBe(`R-${expected}`);
      expect(formatBriefingCode("C", seq)).toBe(cardCode);
      expect(formatBriefingCode("R", seq)).toBe(releaseCode);
      expect(TASK_CARD_CODE_RE.test(cardCode)).toBe(true);
      expect(RELEASE_CODE_RE.test(releaseCode)).toBe(true);
      expect(BRIEFING_CODE_RE.test(cardCode)).toBe(true);
      expect(BRIEFING_CODE_RE.test(releaseCode)).toBe(true);
      expect(parseTaskCardCode(cardCode)).toBe(seq);
      expect(parseTaskCardCode(cardCode.toLowerCase())).toBe(seq);
      expect(parseReleaseCode(releaseCode)).toBe(seq);
      expect(parseReleaseCode(releaseCode.toLowerCase())).toBe(seq);
      expect(parseTaskCardCode(releaseCode)).toBeNull();
      expect(parseReleaseCode(cardCode)).toBeNull();
      expect(isValidBriefingCode(cardCode, "C")).toBe(true);
      expect(isValidBriefingCode(cardCode, "R")).toBe(false);
      expect(isValidBriefingCode(releaseCode, "R")).toBe(true);
      expect(isValidBriefingCode(releaseCode, "C")).toBe(false);
    }
  });

  test("T93.2: exhaustive 1..32,767 uniqueness, fixed width, zero I/L/O/U, reversibility, and tier monotonicity", () => {
    expect(FIXED3_LETTERS.length).toBe(22);
    expect(FIXED3_ALPHABET.length).toBe(32);
    expect(/[ILOU]/i.test(FIXED3_ALPHABET)).toBe(false);

    const seen = new Set<string>();
    const allowedCharSet = new Set(FIXED3_ALPHABET.split(""));
    const forbidden = new Set(["I", "L", "O", "U", "i", "l", "o", "u"]);
    let prevTier12 = "";
    let prevTier3 = "";

    for (let seq = FIXED3_MIN_SEQ; seq <= FIXED3_MAX_SEQ; seq += 1) {
      const code = formatFixed3Code(seq);
      expect(code.length).toBe(3);
      expect(FIXED3_CODE_RE.test(code)).toBe(true);

      for (let i = 0; i < 3; i += 1) {
        const ch = code[i]!;
        expect(forbidden.has(ch)).toBe(false);
        expect(allowedCharSet.has(ch)).toBe(true);
      }

      expect(seen.has(code)).toBe(false);
      seen.add(code);

      expect(parseFixed3Code(code)).toBe(seq);

      if (seq <= 3199) {
        if (prevTier12) expect(code > prevTier12).toBe(true);
        prevTier12 = code;
      } else {
        if (prevTier3) expect(code > prevTier3).toBe(true);
        prevTier3 = code;
      }
    }

    expect(seen.size).toBe(32767);
    expect(seen.has("000")).toBe(false);
  });

  test("T93.3: rejects out-of-range sequences, confusable letters I/L/O/U, 000, and malformed inputs", () => {
    for (const bad of [0, -1, -100, 32768, 99999, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => formatFixed3Code(bad)).toThrow(RangeError);
    }

    const invalidBodies = [
      "",
      "0",
      "01",
      "000",
      "0001",
      "I00",
      "0I0",
      "00I",
      "L00",
      "0L0",
      "00L",
      "O00",
      "0O0",
      "00O",
      "U00",
      "0U0",
      "00U",
      "i12",
      "l12",
      "o12",
      "u12",
      "A-0",
      "C-001",
    ];
    for (const body of invalidBodies) {
      expect(parseFixed3Code(body)).toBeNull();
      expect(isValidFixed3Code(body)).toBe(false);
    }

    const invalidBriefing = [
      "",
      "C-000",
      "R-000",
      "C-I00",
      "R-L01",
      "C-O99",
      "R-U10",
      "X-001",
      "C-01",
      "C-0001",
      "C001",
      "001",
    ];
    for (const code of invalidBriefing) {
      expect(parseBriefingCode(code)).toBeNull();
      expect(isValidBriefingCode(code)).toBe(false);
    }
  });

  test("T93.4: comparator ordering, text extraction, and commit checklist backfill with alphanumeric codes", () => {
    const unorderedBodies = ["ZZZ", "00A", "Z99", "B00", "A00", "999", "047", "001"];
    expect([...unorderedBodies].sort(compareFixed3Codes)).toEqual([
      "001",
      "047",
      "999",
      "A00",
      "B00",
      "Z99",
      "00A",
      "ZZZ",
    ]);

    const unorderedCodes = ["R-00A", "C-ZZZ", "R-014", "C-00A", "C-Z99", "C-A00", "C-047", "R-B12"];
    expect([...unorderedCodes].sort(compareBriefingCodes)).toEqual([
      "C-047",
      "C-A00",
      "C-Z99",
      "C-00A",
      "C-ZZZ",
      "R-014",
      "R-B12",
      "R-00A",
    ]);

    const extracted = extractBriefingCodes(
      "Merge [c-a00/chk_12] & [R-B12] after C-047; ignore C-000, C-I00, ABC-001, C-0012; dup C-A00; final (C-00A)",
    );
    expect(extracted).toEqual([
      { prefix: "C", body: "A00", seq: 1000, code: "C-A00" },
      { prefix: "R", body: "B12", seq: 1112, code: "R-B12" },
      { prefix: "C", body: "047", seq: 47, code: "C-047" },
      { prefix: "C", body: "00A", seq: 3200, code: "C-00A" },
    ]);

    expect(extractBriefingCodes("[C-A00/chk_1] [R-B12]", "C").map((x) => x.code)).toEqual(["C-A00"]);
    expect(extractBriefingCodes("[C-A00/chk_1] [R-B12]", "R").map((x) => x.code)).toEqual(["R-B12"]);

    // Commit checklist parsing & backfill works seamlessly on A00 / Z99 / 00A tags
    expect(parseChecklistIdsFromCommitSubject("[C-A00/chk_41] feat: fixed3")).toEqual(["chk_41"]);
    expect(parseChecklistIdsFromCommitSubject("[C-00A/chk_1,chk_2] fix: tier3")).toEqual([
      "chk_1",
      "chk_2",
    ]);

    const backfilled = backfillChecklistCommitShas(
      [
        { id: "chk_1", title: "Item 1", checked: true, updatedAt: 1 },
        { id: "chk_2", title: "Item 2", checked: true, updatedAt: 1 },
      ],
      [
        { sha: "2222222222222222", subject: "[C-00A/chk_2] tier3 commit" },
        { sha: "1111111111111111", subject: "[C-A00/chk_1] tier2 commit" },
      ],
    );
    expect(backfilled[0]!.commitSha).toBe("1111111111111111");
    expect(backfilled[1]!.commitSha).toBe("2222222222222222");
  });

  test("T93.5: DB sequence allocation, TaskCardService, and ReleaseService seamlessly cross 999 -> A00 -> Z99 -> 00A -> ZZZ", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-t93-"));
    const repoDir = await createTestGitRepo(dir, "repo");
    const headCommit = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
    const sqlite = new AnnaSqlite(join(dir, "anna.db"));
    const repos = createRepositories(sqlite);
    const journal = new EventJournal(sqlite);
    const taskCards = new TaskCardService({ repos, journal });
    const releases = new ReleaseService({ sqlite, repos, journal });

    try {
      const project = repos.projects.create({
        name: "T93-Project",
        slug: "t93-project",
        rootPath: repoDir,
        defaultBranch: "main",
        integrationBranch: "main",
        botKind: "dev",
        color: "#5E81AC",
        logoPath: null,
        orchestratorCli: "antigravity",
      });

      // 1) TaskCard sequence rollover through all tier boundaries
      sqlite.db.query("UPDATE projects SET next_card_seq = 999 WHERE id = ?").run(project.id);
      expect(repos.projects.allocateCardSeq(project.id)).toEqual({ seq: 999, code: "C-999" });

      const subAgent = repos.subAgents.create({
        projectId: project.id,
        code: "BE-WORKER",
        taskTitle: "Tier 2 rollover",
        taskSpecMd: "Test A00 allocation",
        isolationMode: "worktree",
        branch: "wt/be-t93",
        worktreePath: join(dir, "wt-be"),
        baseCommit: headCommit,
        portOffset: 100,
        cliDriver: "antigravity",
        status: "running",
        rawLogPath: join(dir, "be.log"),
      });

      const cardA00 = taskCards.onWorkerSpawned({ project, subAgent });
      expect(cardA00).not.toBeNull();
      expect(cardA00!.seq).toBe(1000);
      expect(cardA00!.code).toBe("C-A00");
      expect(repos.taskCards.getByCode(project.id, " c-a00 ")?.id).toBe(cardA00!.id);

      sqlite.db.query("UPDATE projects SET next_card_seq = 3199 WHERE id = ?").run(project.id);
      expect(repos.projects.allocateCardSeq(project.id)).toEqual({ seq: 3199, code: "C-Z99" });

      // Next dispatch allocates C-00A (seq 3200) via TaskCardService
      const card00A = taskCards.onWorkerDispatched({
        project,
        subAgent,
        titleHint: "Tier 3 rollover",
        newRound: true,
      });
      expect(card00A.seq).toBe(3200);
      expect(card00A.code).toBe("C-00A");
      expect(repos.taskCards.getByCode(project.id, "c-00a")?.id).toBe(card00A.id);

      sqlite.db.query("UPDATE projects SET next_card_seq = 32767 WHERE id = ?").run(project.id);
      expect(repos.projects.allocateCardSeq(project.id)).toEqual({ seq: 32767, code: "C-ZZZ" });
      expect(() => repos.projects.allocateCardSeq(project.id)).toThrow(RangeError);

      // 2) Release sequence rollover via ProjectRepo + ReleaseService
      sqlite.db.query("UPDATE projects SET next_release_seq = 999 WHERE id = ?").run(project.id);
      expect(repos.projects.allocateReleaseSeq(project.id)).toEqual({ seq: 999, code: "R-999" });

      const recA00 = await releases.recordRelease({
        projectId: project.id,
        channelId: "default",
        targetCommit: headCommit,
        artifactPaths: ["README.md"],
        summaryMd: "Tier 2 release verification",
      });
      expect(recA00.release.seq).toBe(1000);
      expect(recA00.release.code).toBe("R-A00");
      expect(repos.releases.getByCode(project.id, " r-a00 ")?.id).toBe(recA00.release.id);

      sqlite.db.query("UPDATE projects SET next_release_seq = 3199 WHERE id = ?").run(project.id);
      expect(repos.projects.allocateReleaseSeq(project.id)).toEqual({ seq: 3199, code: "R-Z99" });

      const rec00A = await releases.recordRelease({
        projectId: project.id,
        channelId: "default",
        targetCommit: headCommit,
        artifactPaths: ["README.md"],
        summaryMd: "Tier 3 release verification",
      });
      expect(rec00A.release.seq).toBe(3200);
      expect(rec00A.release.code).toBe("R-00A");
      expect(repos.releases.getByCode(project.id, "r-00a")?.id).toBe(rec00A.release.id);

      sqlite.db.query("UPDATE projects SET next_release_seq = 32767 WHERE id = ?").run(project.id);
      expect(repos.projects.allocateReleaseSeq(project.id)).toEqual({ seq: 32767, code: "R-ZZZ" });
      expect(() => repos.projects.allocateReleaseSeq(project.id)).toThrow(RangeError);
    } finally {
      sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
