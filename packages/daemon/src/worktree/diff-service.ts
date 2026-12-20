import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { join, relative, resolve } from "node:path";
import parseDiff from "parse-diff";
import type {
  DiffAnnotationDTO,
  DiffFileDTO,
  DiffFileSummaryDTO,
  DiffHunkDTO,
  DiffLineDTO,
  WorktreeDiffResultDTO,
} from "@anna/shared";
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import { execGit } from "./git.ts";
import { evaluateScopeFence, normalizeRepoRelPath } from "./scope-fence.ts";
import { unlinkNodeModulesJunctionIfPresent } from "./env-isolator.ts";

const IGNORED_SEGMENTS = new Set([".git", "node_modules", "target", "dist", ".next", ".worktrees"]);

function isIgnoredRelPath(relPath: string): boolean {
  const norm = normalizeRepoRelPath(relPath);
  if (!norm) return true;
  const parts = norm.split("/");
  return parts.some((p) => IGNORED_SEGMENTS.has(p));
}

function synthesizeUntrackedPatch(worktreePath: string, relPath: string): string {
  const norm = normalizeRepoRelPath(relPath);
  const fullPath = join(worktreePath, relPath);
  try {
    const st = statSync(fullPath);
    if (!st.isFile() || st.size > 512 * 1024) {
      return `diff --git a/${norm} b/${norm}\nnew file mode 100644\n--- /dev/null\n+++ b/${norm}\n@@ -0,0 +1,1 @@\n+[Binary or large file: ${st.size} bytes]\n`;
    }
    const buf = readFileSync(fullPath);
    // Basic binary check (null byte in first 4KB)
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    if (sample.includes(0)) {
      return `diff --git a/${norm} b/${norm}\nnew file mode 100644\nBinary files /dev/null and b/${norm} differ\n`;
    }
    const text = buf.toString("utf8");
    const rawLines = text.replace(/\r\n/g, "\n").split("\n");
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
      rawLines.pop();
    }
    if (rawLines.length === 0) {
      return `diff --git a/${norm} b/${norm}\nnew file mode 100644\n--- /dev/null\n+++ b/${norm}\n`;
    }
    const body = rawLines.map((line) => `+${line}`).join("\n");
    return [
      `diff --git a/${norm} b/${norm}`,
      `new file mode 100644`,
      `--- /dev/null`,
      `+++ b/${norm}`,
      `@@ -0,0 +1,${rawLines.length} @@`,
      body,
      "",
    ].join("\n");
  } catch {
    return "";
  }
}

function countUntrackedFileLines(worktreePath: string, relPath: string): number {
  const fullPath = join(worktreePath, relPath);
  try {
    const st = statSync(fullPath);
    if (!st.isFile() || st.size > 512 * 1024) {
      return 1;
    }
    const buf = readFileSync(fullPath);
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    if (sample.includes(0)) {
      return 0;
    }
    const text = buf.toString("utf8");
    const rawLines = text.replace(/\r\n/g, "\n").split("\n");
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
      rawLines.pop();
    }
    return rawLines.length;
  } catch {
    return 0;
  }
}

export class DiffService {
  private readonly repos: Repositories;
  private readonly journal: EventJournal;
  private stopped = false;
  private readonly watchers = new Map<
    string,
    { watcher: FSWatcher; timer: ReturnType<typeof setTimeout> | null }
  >();

  constructor(repos: Repositories, journal: EventJournal) {
    this.repos = repos;
    this.journal = journal;
  }

  public startWatching(subAgentId: string, worktreePath: string): void {
    if (this.stopped || this.watchers.has(subAgentId) || !existsSync(worktreePath)) {
      return;
    }
    const subAgent = this.repos.subAgents.getById(subAgentId);
    if (!subAgent || (subAgent.isolationMode ?? "worktree") !== "worktree") {
      return;
    }
    const project = this.repos.projects.getById(subAgent.projectId);
    if (!project || resolve(worktreePath) === resolve(project.rootPath)) {
      return;
    }
    try {
      const entry: { watcher: FSWatcher; timer: ReturnType<typeof setTimeout> | null } = {
        watcher: null as unknown as FSWatcher,
        timer: null,
      };
      const watcher = watch(worktreePath, { recursive: true }, (_eventType, filename) => {
        if (filename && isIgnoredRelPath(String(filename))) return;
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          entry.timer = null;
          if (this.stopped) return;
          void this.refreshAndBroadcast(subAgentId).catch(() => {});
        }, 300);
      });
      watcher.on("error", () => {
        this.stopWatching(subAgentId);
      });
      entry.watcher = watcher;
      this.watchers.set(subAgentId, entry);
    } catch {
      // fs.watch may fail if directory already deleted
    }
  }

  public stopWatching(subAgentId: string): void {
    const entry = this.watchers.get(subAgentId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    try {
      entry.watcher.close();
    } catch {
      // ignore
    }
    this.watchers.delete(subAgentId);
  }

  public stopAll(): void {
    this.stopped = true;
    for (const id of Array.from(this.watchers.keys())) {
      this.stopWatching(id);
    }
  }

  public async computeDiff(
    subAgentId: string,
    contextLines = 3,
    commitSha?: string,
    mode: "base" | "uncommitted" = "base",
  ): Promise<WorktreeDiffResultDTO & { diffHash: string }> {
    const subAgent = this.repos.subAgents.getById(subAgentId);
    if (!subAgent) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const explicitCommit = commitSha?.trim() ?? "";
    if (explicitCommit.length > 0) {
      const project = this.repos.projects.getById(subAgent.projectId);
      if (project && existsSync(project.rootPath)) {
        const sealedCard = this.repos.taskCards.findByProjectAndMergedCommit(
          subAgent.projectId,
          explicitCommit,
        );
        const commitPatch = await this.readMergedCommitPatch(
          project.rootPath,
          explicitCommit,
          contextLines,
          sealedCard?.baseCommit,
        );
        return this.buildDiffFromRawPatch(subAgent, commitPatch, {
          unlinkJunctionOnLockChange: false,
          persistStats: false,
        });
      }
      return {
        subAgentId: subAgent.id,
        branch: subAgent.branch,
        baseCommit: explicitCommit,
        rawPatch: "",
        stats: { add: 0, del: 0 },
        files: [],
        scopeViolations: [],
        annotations: this.repos.annotations.listBySubAgent(subAgentId),
        diffHash: "",
      };
    }

    if (!existsSync(subAgent.worktreePath)) {
      const mergedCommit = subAgent.mergedCommit?.trim() ?? "";
      if (mergedCommit.length > 0) {
        const project = this.repos.projects.getById(subAgent.projectId);
        if (project && existsSync(project.rootPath)) {
          const mergedPatch = await this.readMergedCommitPatch(
            project.rootPath,
            mergedCommit,
            contextLines,
            subAgent.baseCommit,
          );
          if (mergedPatch.trim().length > 0) {
            const result = this.buildDiffFromRawPatch(subAgent, mergedPatch, {
              unlinkJunctionOnLockChange: false,
              persistStats:
                subAgent.diffAdd === 0 && subAgent.diffDel === 0,
            });
            return result;
          }
        }
      }

      return {
        subAgentId: subAgent.id,
        branch: subAgent.branch,
        baseCommit: subAgent.baseCommit,
        rawPatch: "",
        stats: { add: subAgent.diffAdd, del: subAgent.diffDel },
        files: [],
        scopeViolations: subAgent.scopeViolations,
        annotations: this.repos.annotations.listBySubAgent(subAgentId),
        diffHash: subAgent.lastDiffHash ?? "",
      };
    }

    // 1. Resolve effective baseCommit dynamically via `merge-base HEAD <integrationBranch>` so
    //    rebasing a worktree onto a newer main never inflates diff/ScopeFence with upstream commits (§6.2).
    const project = this.repos.projects.getById(subAgent.projectId);
    const effectiveBaseCommit = await this.resolveEffectiveWorktreeBase(subAgent, project);
    const effectiveSubAgent =
      effectiveBaseCommit !== subAgent.baseCommit
        ? { ...subAgent, baseCommit: effectiveBaseCommit }
        : subAgent;

    // 1b. Tracked changes vs effectiveBaseCommit (or HEAD when mode === "uncommitted")
    const diffTargetRef = mode === "uncommitted" ? "HEAD" : effectiveBaseCommit;
    const diffRes = await execGit(
      subAgent.worktreePath,
      ["--no-optional-locks", "diff", `-U${contextLines}`, diffTargetRef],
      { allowFailure: true },
    );

    // 2. Untracked new files via git --no-optional-locks status --porcelain=v2 -z
    const statusRes = await execGit(
      subAgent.worktreePath,
      ["--no-optional-locks", "status", "--porcelain=v2", "-uall", "-z"],
      { allowFailure: true },
    );
    const untrackedFiles: string[] = [];
    if (statusRes.exitCode === 0 && statusRes.stdout) {
      const tokens = statusRes.stdout.split("\0");
      for (const tok of tokens) {
        if (tok.startsWith("? ")) {
          const rel = normalizeRepoRelPath(tok.slice(2));
          if (rel && !isIgnoredRelPath(rel)) {
            untrackedFiles.push(rel);
          }
        }
      }
    }

    const patchParts: string[] = [];
    if (diffRes.stdout.trim().length > 0) {
      patchParts.push(diffRes.stdout.endsWith("\n") ? diffRes.stdout : `${diffRes.stdout}\n`);
    }
    for (const rel of untrackedFiles) {
      const synth = synthesizeUntrackedPatch(subAgent.worktreePath, rel);
      if (synth) patchParts.push(synth);
    }

    const rawPatch = patchParts.join("");
    return this.buildDiffFromRawPatch(effectiveSubAgent, rawPatch, {
      unlinkJunctionOnLockChange: true,
      persistStats: true,
    });
  }

  /**
   * Self-heals stale `baseCommit` after a Worker worktree rebases onto a newer integration branch (§6.2).
   * Only advances when `subAgent.baseCommit` is a strict ancestor of `merge-base(HEAD, integrationBranch)`.
   */
  private async resolveEffectiveWorktreeBase(
    subAgent: NonNullable<ReturnType<Repositories["subAgents"]["getById"]>>,
    project: ReturnType<Repositories["projects"]["getById"]>,
  ): Promise<string> {
    const storedBase = subAgent.baseCommit?.trim() ?? "";
    const integrationBranch = project?.integrationBranch?.trim() ?? "";
    if (!storedBase || !integrationBranch) return storedBase;

    const mbRes = await execGit(
      subAgent.worktreePath,
      ["--no-optional-locks", "merge-base", "HEAD", integrationBranch],
      { allowFailure: true, timeoutMs: 5000 },
    );
    if (mbRes.exitCode !== 0) return storedBase;
    const mergeBase = mbRes.stdout.trim();
    if (!mergeBase || mergeBase === storedBase) return storedBase;

    const ancRes = await execGit(
      subAgent.worktreePath,
      ["--no-optional-locks", "merge-base", "--is-ancestor", storedBase, mergeBase],
      { allowFailure: true, timeoutMs: 5000 },
    );
    if (ancRes.exitCode !== 0) return storedBase;

    // Self-heal persisted baseCommit on both sub_agent and active task_card
    this.repos.subAgents.update(subAgent.id, { baseCommit: mergeBase });
    const activeCard = this.repos.taskCards.findActiveBySubAgent(subAgent.id);
    if (activeCard && activeCard.baseCommit !== mergeBase) {
      this.repos.taskCards.update(activeCard.id, {
        baseCommit: mergeBase,
        ...(activeCard.cardBaseCommit === storedBase ? { cardBaseCommit: mergeBase } : {}),
      });
    }
    return mergeBase;
  }

  /**
   * Reads the real unified patch of a merged commit from the main project repository
   * after the sub-agent worktree has been reclaimed.
   * Uses `-m --first-parent` so `--no-ff` merge commits emit a standard diff against
   * the pre-merge integration parent instead of an empty combined diff.
   */
  private async readMergedCommitPatch(
    projectRoot: string,
    mergedCommit: string,
    contextLines: number,
    baseCommit?: string | null,
  ): Promise<string> {
    // Check commit parents: for fast-forward merges (1 parent) where baseCommit is a strict ancestor
    // of mergedCommit, diff `baseCommit..mergedCommit` so multi-commit worker branches retain their
    // complete combined patch after worktree reclamation.
    const trimmedBase = baseCommit?.trim() ?? "";
    if (trimmedBase && trimmedBase !== mergedCommit) {
      const parentsRes = await execGit(
        projectRoot,
        ["--no-optional-locks", "rev-list", "--parents", "-n", "1", mergedCommit],
        { allowFailure: true },
      );
      const tokens = parentsRes.stdout.trim().split(/\s+/).filter(Boolean);
      const parentCount = Math.max(0, tokens.length - 1);
      if (parentCount <= 1) {
        const anc = await execGit(
          projectRoot,
          ["--no-optional-locks", "merge-base", "--is-ancestor", trimmedBase, mergedCommit],
          { allowFailure: true },
        );
        if (anc.exitCode === 0) {
          const rangeDiff = await execGit(
            projectRoot,
            [
              "--no-optional-locks",
              "diff",
              "--no-ext-diff",
              `-U${contextLines}`,
              trimmedBase,
              mergedCommit,
            ],
            { allowFailure: true },
          );
          if (rangeDiff.exitCode === 0 && rangeDiff.stdout.trim().length > 0) {
            return rangeDiff.stdout.endsWith("\n") ? rangeDiff.stdout : `${rangeDiff.stdout}\n`;
          }
        }
      }
    }

    const showRes = await execGit(
      projectRoot,
      [
        "--no-optional-locks",
        "show",
        "--root",
        "-m",
        "--first-parent",
        "--format=",
        "--patch",
        "--no-ext-diff",
        `-U${contextLines}`,
        mergedCommit,
      ],
      { allowFailure: true },
    );
    if (showRes.exitCode === 0 && showRes.stdout.trim().length > 0) {
      return showRes.stdout.endsWith("\n") ? showRes.stdout : `${showRes.stdout}\n`;
    }

    // Secondary fallback: diff directly against first parent when `--root -m` yielded no patch
    const statRes = await execGit(
      projectRoot,
      ["--no-optional-locks", "show", "--stat", "--format=", mergedCommit],
      { allowFailure: true },
    );
    if (statRes.exitCode === 0 && statRes.stdout.trim().length > 0) {
      const parentDiff = await execGit(
        projectRoot,
        [
          "--no-optional-locks",
          "diff",
          "--no-ext-diff",
          `-U${contextLines}`,
          `${mergedCommit}^1`,
          mergedCommit,
        ],
        { allowFailure: true },
      );
      if (parentDiff.exitCode === 0 && parentDiff.stdout.trim().length > 0) {
        return parentDiff.stdout.endsWith("\n") ? parentDiff.stdout : `${parentDiff.stdout}\n`;
      }
    }

    return "";
  }

  private buildDiffFromRawPatch(
    subAgent: NonNullable<ReturnType<Repositories["subAgents"]["getById"]>>,
    rawPatch: string,
    options: { unlinkJunctionOnLockChange: boolean; persistStats: boolean },
  ): WorktreeDiffResultDTO & { diffHash: string } {
    const parsedFiles = rawPatch.trim().length > 0 ? parseDiff(rawPatch) : [];

    // Check if package.json / bun.lock changed and unlink junction safely
    const changedPaths: string[] = [];
    for (const pf of parsedFiles) {
      const pathCandidate = pf.to && pf.to !== "/dev/null" ? pf.to : pf.from ?? "";
      const norm = normalizeRepoRelPath(pathCandidate);
      if (norm && !isIgnoredRelPath(norm)) {
        changedPaths.push(norm);
      }
    }
    if (
      options.unlinkJunctionOnLockChange &&
      changedPaths.some(
        (p) => p === "package.json" || p === "bun.lock" || p === "pnpm-lock.yaml",
      )
    ) {
      unlinkNodeModulesJunctionIfPresent(subAgent.worktreePath);
    }

    const scopeViolations = evaluateScopeFence(changedPaths, subAgent.allowedPaths);
    const violationSet = new Set(scopeViolations);
    const annotations = this.repos.annotations.listBySubAgent(subAgent.id);

    const annotationsByFile = new Map<string, DiffAnnotationDTO[]>();
    for (const ann of annotations) {
      const key = normalizeRepoRelPath(ann.filePath);
      const list = annotationsByFile.get(key) ?? [];
      list.push(ann);
      annotationsByFile.set(key, list);
    }

    let totalAdd = 0;
    let totalDel = 0;
    const files: DiffFileDTO[] = [];

    for (const pf of parsedFiles) {
      const filePath = normalizeRepoRelPath(
        pf.to && pf.to !== "/dev/null" ? pf.to : pf.from ?? "",
      );
      if (!filePath || isIgnoredRelPath(filePath)) continue;

      let flag: "A" | "M" | "D" | "R" = "M";
      if (pf.new || pf.from === "/dev/null") flag = "A";
      else if (pf.deleted || pf.to === "/dev/null") flag = "D";
      else if (pf.from && pf.to && pf.from !== pf.to) flag = "R";

      const fileAnns = annotationsByFile.get(filePath) ?? [];
      let lineCounter = 0;
      const hunks: DiffHunkDTO[] = (pf.chunks ?? []).map((chunk) => {
        const lines: DiffLineDTO[] = chunk.changes.map((chg) => {
          const idx = lineCounter++;
          const type: "add" | "del" | "ctx" =
            chg.type === "add" ? "add" : chg.type === "del" ? "del" : "ctx";
          const oldLine =
            chg.type === "del"
              ? chg.ln
              : chg.type === "normal"
                ? chg.ln1
                : null;
          const newLine =
            chg.type === "add"
              ? chg.ln
              : chg.type === "normal"
                ? chg.ln2
                : null;
          const matchedAnns = fileAnns.filter(
            (a) =>
              a.lineIndex === idx ||
              (newLine !== null && a.newLine === newLine) ||
              (oldLine !== null && a.oldLine === oldLine),
          );
          return {
            lineIndex: idx,
            oldLine,
            newLine,
            type,
            content: chg.content,
            annotations: matchedAnns,
          };
        });
        return {
          header: chunk.content,
          oldStart: chunk.oldStart,
          oldLines: chunk.oldLines,
          newStart: chunk.newStart,
          newLines: chunk.newLines,
          lines,
        };
      });

      const add = pf.additions ?? 0;
      const del = pf.deletions ?? 0;
      totalAdd += add;
      totalDel += del;

      files.push({
        filePath,
        ...(flag === "R" && pf.from ? { oldPath: normalizeRepoRelPath(pf.from) } : {}),
        flag,
        add,
        del,
        scopeViolated: violationSet.has(filePath),
        fixingAnnotationsCount: fileAnns.filter((a) => a.status === "fixing").length,
        hunks,
      });
    }

    const diffHash = createHash("sha256").update(rawPatch).digest("hex");

    if (options.persistStats) {
      this.repos.subAgents.update(subAgent.id, {
        diffAdd: totalAdd,
        diffDel: totalDel,
        scopeViolations,
      });
    }

    return {
      subAgentId: subAgent.id,
      branch: subAgent.branch,
      baseCommit: subAgent.baseCommit,
      rawPatch,
      stats: { add: totalAdd, del: totalDel },
      files,
      scopeViolations,
      annotations,
      diffHash,
    };
  }

  /**
   * Computes net added/deleted lines in `worktreePath` since `baselineCommit` (including committed
   * commits after `baselineCommit`, staged/unstaged working-tree edits, and untracked files).
   * Returns `null` when `baselineCommit` is missing or not an ancestor of `HEAD`.
   */
  public async computeNetDiffFromBaseline(
    worktreePath: string,
    baselineCommit: string | null | undefined,
  ): Promise<{ add: number; del: number } | null> {
    const cleanBase = baselineCommit?.trim() ?? "";
    if (!cleanBase || !worktreePath || !existsSync(worktreePath)) {
      return null;
    }
    const ancRes = await execGit(
      worktreePath,
      ["--no-optional-locks", "merge-base", "--is-ancestor", cleanBase, "HEAD"],
      { allowFailure: true, timeoutMs: 5000 },
    );
    if (ancRes.exitCode !== 0) {
      return null;
    }
    const [numRes, statusRes] = await Promise.all([
      execGit(
        worktreePath,
        ["--no-optional-locks", "diff", "--numstat", cleanBase],
        { allowFailure: true, timeoutMs: 8000 },
      ),
      execGit(
        worktreePath,
        ["--no-optional-locks", "status", "--porcelain=v2", "-uall", "-z"],
        { allowFailure: true, timeoutMs: 5000 },
      ),
    ]);
    if (numRes.exitCode !== 0) {
      return null;
    }
    let add = 0;
    let del = 0;
    for (const line of numRes.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      const rel = normalizeRepoRelPath(parts[2] ?? "");
      if (rel && isIgnoredRelPath(rel)) continue;
      const a = Number(parts[0]);
      const d = Number(parts[1]);
      if (Number.isFinite(a)) add += a;
      if (Number.isFinite(d)) del += d;
    }
    if (statusRes.exitCode === 0 && statusRes.stdout) {
      for (const tok of statusRes.stdout.split("\0")) {
        if (tok.startsWith("? ")) {
          const rel = normalizeRepoRelPath(tok.slice(2));
          if (rel && !isIgnoredRelPath(rel)) {
            add += countUntrackedFileLines(worktreePath, rel);
          }
        }
      }
    }
    return { add, del };
  }

  /**
   * Re-scans a sub-agent worktree, resolves any fixing annotations whose target file/line changed,
   * updates the active `task_card` net diff stats (`cardDiffAdd`/`cardDiffDel`), and emits
   * `worktree.diffUpdated`.
   */
  public async refreshAndBroadcast(
    subAgentId: string,
    options?: { markModifiedAnnotationsFixed?: boolean },
  ): Promise<{
    diff: WorktreeDiffResultDTO & { diffHash: string };
    fixedAnnotationIds: string[];
    cardStats: { add: number; del: number } | null;
  }> {
    const subAgent = this.repos.subAgents.getById(subAgentId);
    if (!subAgent) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const diff = await this.computeDiff(subAgentId);
    let fixedAnnotationIds: string[] = [];

    if (options?.markModifiedAnnotationsFixed !== false) {
      const fixing = this.repos.annotations.listFixingBySubAgent(subAgentId);
      const toFix: string[] = [];
      for (const ann of fixing) {
        const normTarget = normalizeRepoRelPath(ann.filePath);
        const fileEntry = diff.files.find((f) => f.filePath === normTarget);
        if (!fileEntry) continue;
        // Check if file content at/around snippet changed compared to when annotation was created
        const allLines = fileEntry.hunks.flatMap((h) => h.lines);
        const snippetClean = ann.codeSnippet.replace(/^[+-]/, "").trim();
        const stillExactUnchanged = allLines.some((line) => {
          const lineMatch =
            (ann.newLine !== null && line.newLine === ann.newLine) ||
            line.lineIndex === ann.lineIndex;
          return lineMatch && line.content.replace(/^[+-]/, "").trim() === snippetClean;
        });
        if (!stillExactUnchanged || diff.diffHash !== subAgent.lastDiffHash) {
          toFix.push(ann.id);
        }
      }
      if (toFix.length > 0) {
        fixedAnnotationIds = this.repos.annotations.markFixed(toFix);
      }
    }

    this.repos.subAgents.update(subAgentId, {
      lastDiffHash: diff.diffHash,
    });

    // Compute per-card net diff against `cardBaseCommit` and keep the active card synced.
    let cardStats: { add: number; del: number } | null = null;
    const activeCard = this.repos.taskCards.findActiveBySubAgent(subAgentId);
    if (activeCard) {
      const cardBase = activeCard.cardBaseCommit?.trim() ?? "";
      if (cardBase) {
        if (cardBase === diff.baseCommit) {
          cardStats = { add: diff.stats.add, del: diff.stats.del };
        } else if (existsSync(subAgent.worktreePath)) {
          cardStats = await this.computeNetDiffFromBaseline(subAgent.worktreePath, cardBase);
        }
      }
      const nextCardAdd = cardStats ? cardStats.add : (activeCard.cardDiffAdd ?? null);
      const nextCardDel = cardStats ? cardStats.del : (activeCard.cardDiffDel ?? null);
      const changed =
        activeCard.diffAdd !== diff.stats.add ||
        activeCard.diffDel !== diff.stats.del ||
        (activeCard.cardDiffAdd ?? null) !== nextCardAdd ||
        (activeCard.cardDiffDel ?? null) !== nextCardDel;
      if (changed) {
        const updatedCard = this.repos.taskCards.update(activeCard.id, {
          diffAdd: diff.stats.add,
          diffDel: diff.stats.del,
          ...(cardStats ? { cardDiffAdd: cardStats.add, cardDiffDel: cardStats.del } : {}),
        });
        if (updatedCard) {
          const latestSa = this.repos.subAgents.getById(subAgentId) ?? subAgent;
          this.journal.append({
            type: "taskCard.updated",
            projectId: subAgent.projectId,
            subAgentId: subAgent.id,
            payload: {
              card: {
                ...updatedCard,
                branch: latestSa.branch,
                isolationMode: latestSa.isolationMode,
                cliDriver: latestSa.cliDriver,
                modelId: latestSa.modelId ?? null,
                thinking: latestSa.thinking ?? null,
                allowedPaths: latestSa.allowedPaths,
              },
            },
          });
        }
      }
    }

    const filesSummary: DiffFileSummaryDTO[] = diff.files.map((f) => ({
      filePath: f.filePath,
      ...(f.oldPath ? { oldPath: f.oldPath } : {}),
      flag: f.flag,
      add: f.add,
      del: f.del,
      scopeViolated: f.scopeViolated,
      fixingAnnotationsCount: f.fixingAnnotationsCount,
    }));

    this.journal.emitTransient({
      type: "worktree.diffUpdated",
      projectId: subAgent.projectId,
      subAgentId: subAgent.id,
      payload: {
        subAgentId: subAgent.id,
        stats: diff.stats,
        scopeViolations: diff.scopeViolations,
        filesSummary,
        fixedAnnotationIds,
      },
    });

    return { diff, fixedAnnotationIds, cardStats };
  }

  public async inspectProjectFence(projectId: string): Promise<{
    violationsCount: number;
    details: Array<{ subAgentId: string; code: string; violations: string[] }>;
  }> {
    const agents = this.repos.subAgents
      .list({ projectId })
      .filter((a) => !["discarded", "archived", "pending_gc", "ok"].includes(a.status));

    const details: Array<{ subAgentId: string; code: string; violations: string[] }> = [];
    let violationsCount = 0;

    for (const agent of agents) {
      const diff = await this.computeDiff(agent.id);
      violationsCount += diff.scopeViolations.length;
      details.push({
        subAgentId: agent.id,
        code: agent.code,
        violations: diff.scopeViolations,
      });
    }

    return { violationsCount, details };
  }
}

export function getRelativeSafe(root: string, target: string): string {
  return normalizeRepoRelPath(relative(root, target));
}
