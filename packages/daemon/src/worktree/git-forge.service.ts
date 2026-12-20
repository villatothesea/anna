/**
 * Wave 3 N-P1-1: Lightweight Git Forge Service (`gh` / `glab` CLI wrapper).
 *
 * Design invariants:
 * - Zero heavy SDKs and ZERO background polling timers (lazy on-demand invocation only).
 * - Built-in Rate-Limit Circuit Breaker (`rateLimitResetAtMs`) prevents hammering GitHub/GitLab APIs.
 * - External Fork PR Security Lock: checking out ANY cross-repository Fork PR mandatorily locks
 *   automation scripts (`anna.yaml` setup/teardown/verify blocked) to prevent supply-chain RCE.
 * - 5-Fold Safe Archive Gate: only archives after verifying (1) PR MERGED, (2) working tree clean,
 *   (3) zero unpushed commits, (4) sub-agent ownership & non-running status, (5) URL/PR idempotency.
 */
import {
  AnnaRpcError,
  JSON_RPC_ERRORS,
  type ForgeCheckoutPrResultDTO,
  type ForgeCiCheckDTO,
  type ForgeCiStatusDTO,
  type ForgePrResultDTO,
  type ForgeSafeArchiveResultDTO,
  type GitForgeProvider,
} from "@anna/shared";
import type { Repositories } from "../db/repos/index.ts";
import type { LifecycleService } from "../orchestrator/lifecycle-service.ts";
import { resolveUnifiedRoleOrProfile } from "../orchestrator/unified-role.ts";

export interface ForgeCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type ForgeCommandRunner = (
  cmd: string[],
  cwd: string,
) => Promise<ForgeCommandResult>;

const RATE_LIMIT_RE = /rate limit|secondary rate limit|HTTP 403|HTTP 429|API rate limit exceeded/i;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const DEFAULT_FORGE_CMD_TIMEOUT_MS = 30_000;

function assertSafeForgeArg(label: string, value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("-")) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Invalid ${label}: value must not start with '-' (argument injection blocked)`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  return trimmed;
}

async function defaultRunCommand(cmd: string[], cwd: string): Promise<ForgeCommandResult> {
  const proc = Bun.spawn(cmd, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, DEFAULT_FORGE_CMD_TIMEOUT_MS);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) {
      return { exitCode: 124, stdout, stderr: `${stderr}\nCommand timed out after ${DEFAULT_FORGE_CMD_TIMEOUT_MS}ms`.trim() };
    }
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

export function detectForgeProviderFromRemote(remoteUrl: string): GitForgeProvider {
  const lower = remoteUrl.toLowerCase();
  if (lower.includes("github.com") || lower.includes("github.")) return "github";
  if (lower.includes("gitlab.com") || lower.includes("gitlab.")) return "gitlab";
  return "unknown";
}

export class GitForgeService {
  private readonly repos: Repositories;
  private readonly lifecycle?: LifecycleService;
  private readonly runCmd: ForgeCommandRunner;
  private readonly now: () => number;
  private rateLimitResetAtMs = 0;

  constructor(deps: {
    repos: Repositories;
    lifecycle?: LifecycleService;
    runCmd?: ForgeCommandRunner;
    now?: () => number;
  }) {
    this.repos = deps.repos;
    this.lifecycle = deps.lifecycle;
    this.runCmd = deps.runCmd ?? defaultRunCommand;
    this.now = deps.now ?? (() => Date.now());
  }

  private assertNotRateLimited(): void {
    const nowMs = this.now();
    if (this.rateLimitResetAtMs > nowMs) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Git Forge API rate-limit circuit breaker active until ${new Date(this.rateLimitResetAtMs).toISOString()}`,
        JSON_RPC_ERRORS.CONFLICT,
        { code: "FORGE_RATE_LIMITED", resetAt: this.rateLimitResetAtMs },
      );
    }
  }

  private checkAndTripRateLimit(res: ForgeCommandResult): boolean {
    if (res.exitCode !== 0 && RATE_LIMIT_RE.test(`${res.stderr}\n${res.stdout}`)) {
      this.rateLimitResetAtMs = this.now() + DEFAULT_RATE_LIMIT_COOLDOWN_MS;
      return true;
    }
    return false;
  }

  private async detectProvider(cwd: string): Promise<GitForgeProvider> {
    const res = await this.runCmd(["git", "remote", "get-url", "origin"], cwd);
    if (res.exitCode !== 0) return "unknown";
    return detectForgeProviderFromRemote(res.stdout.trim());
  }

  public async createPr(input: {
    projectId: string;
    subAgentId?: string;
    title: string;
    body?: string;
    baseBranch?: string;
    headBranch?: string;
    draft?: boolean;
  }): Promise<ForgePrResultDTO> {
    this.assertNotRateLimited();
    const project = this.repos.projects.getById(input.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${input.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const sa = input.subAgentId ? this.repos.subAgents.getById(input.subAgentId) : null;
    const cwd = sa?.worktreePath || project.rootPath;
    const provider = await this.detectProvider(cwd);
    const title = assertSafeForgeArg("title", input.title);
    const baseBranch = assertSafeForgeArg("baseBranch", input.baseBranch?.trim() || project.defaultBranch || "main");
    const rawHeadBranch = input.headBranch?.trim() || sa?.branch || "";
    const headBranch =
      rawHeadBranch && rawHeadBranch !== "(direct)"
        ? assertSafeForgeArg("headBranch", rawHeadBranch)
        : rawHeadBranch;
    const draft = Boolean(input.draft);

    if (provider === "gitlab") {
      const args = [
        "glab",
        "mr",
        "create",
        "--title",
        title,
        "--description",
        input.body ?? "",
        "--target-branch",
        baseBranch,
      ];
      if (headBranch && headBranch !== "(direct)") args.push("--source-branch", headBranch);
      if (draft) args.push("--draft");
      const res = await this.runCmd(args, cwd);
      if (this.checkAndTripRateLimit(res) || res.exitCode !== 0) {
        throw new AnnaRpcError("INTERNAL_ERROR", `glab mr create failed: ${res.stderr || res.stdout}`, JSON_RPC_ERRORS.INTERNAL_ERROR);
      }
      const urlMatch = res.stdout.match(/https?:\/\/\S+/);
      const numMatch = res.stdout.match(/!(\d+)|merge_requests\/(\d+)/);
      return {
        provider: "gitlab",
        prNumber: numMatch ? Number(numMatch[1] || numMatch[2]) : null,
        url: urlMatch ? urlMatch[0] : res.stdout.trim(),
        headBranch,
        baseBranch,
        draft,
      };
    }

    // Default to GitHub (`gh`)
    const args = [
      "gh",
      "pr",
      "create",
      "--title",
      title,
      "--body",
      input.body ?? "",
      "--base",
      baseBranch,
    ];
    if (headBranch && headBranch !== "(direct)") args.push("--head", headBranch);
    if (draft) args.push("--draft");
    const res = await this.runCmd(args, cwd);
    if (this.checkAndTripRateLimit(res) || res.exitCode !== 0) {
      throw new AnnaRpcError("INTERNAL_ERROR", `gh pr create failed: ${res.stderr || res.stdout}`, JSON_RPC_ERRORS.INTERNAL_ERROR);
    }
    const url = res.stdout.match(/https?:\/\/\S+/)?.[0] ?? res.stdout.trim();
    const numMatch = url.match(/\/pull\/(\d+)/);
    return {
      provider: provider === "unknown" ? "github" : provider,
      prNumber: numMatch ? Number(numMatch[1]) : null,
      url,
      headBranch,
      baseBranch,
      draft,
    };
  }

  public async getCiStatus(input: {
    projectId: string;
    prNumber?: number;
    branch?: string;
  }): Promise<ForgeCiStatusDTO> {
    const project = this.repos.projects.getById(input.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${input.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const nowMs = this.now();
    const provider = await this.detectProvider(project.rootPath);
    if (this.rateLimitResetAtMs > nowMs) {
      return {
        provider,
        prNumber: input.prNumber ?? null,
        overallState: "unknown",
        checks: [],
        rateLimited: true,
        rateLimitResetAt: this.rateLimitResetAtMs,
      };
    }

    const safeBranchArg = input.branch ? assertSafeForgeArg("branch", input.branch) : undefined;
    const args =
      provider === "gitlab"
        ? ["glab", "ci", "status", "--compact"]
        : [
            "gh",
            "pr",
            "checks",
            "--json",
            "name,state,link",
            ...(input.prNumber
              ? ["--", String(input.prNumber)]
              : safeBranchArg
                ? ["--", safeBranchArg]
                : []),
          ];
    const res = await this.runCmd(args, project.rootPath);
    if (this.checkAndTripRateLimit(res)) {
      return {
        provider,
        prNumber: input.prNumber ?? null,
        overallState: "unknown",
        checks: [],
        rateLimited: true,
        rateLimitResetAt: this.rateLimitResetAtMs,
      };
    }

    const checks: ForgeCiCheckDTO[] = [];
    try {
      const parsed = JSON.parse(res.stdout) as Array<{ name?: string; state?: string; link?: string }>;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const st = (item.state ?? "").toUpperCase();
          const norm: ForgeCiCheckDTO["state"] =
            st === "SUCCESS" || st === "PASS" || st === "COMPLETED"
              ? "success"
              : st === "FAILURE" || st === "ERROR" || st === "FAIL"
                ? "failure"
                : st === "PENDING" || st === "IN_PROGRESS" || st === "QUEUED"
                  ? "pending"
                  : st === "SKIPPED"
                    ? "skipped"
                    : "unknown";
          checks.push({
            name: item.name || "check",
            state: norm,
            url: item.link ?? null,
          });
        }
      }
    } catch {
      // fallback plain text output
    }

    const overallState: ForgeCiStatusDTO["overallState"] =
      checks.some((c) => c.state === "failure")
        ? "failure"
        : checks.some((c) => c.state === "pending")
          ? "pending"
          : checks.length > 0 && checks.every((c) => c.state === "success" || c.state === "skipped")
            ? "success"
            : res.exitCode === 0
              ? "success"
              : "unknown";

    return {
      provider,
      prNumber: input.prNumber ?? null,
      overallState,
      checks,
      rateLimited: false,
      rateLimitResetAt: null,
    };
  }

  /**
   * Checks out a PR into an isolated workspace and MANDATORILY locks all repo automation scripts
   * (`anna.yaml` setup/teardown/verify) whenever `isCrossRepository === true` (external Fork PR).
   */
  public async checkoutPr(input: {
    projectId: string;
    prNumber: number;
    profileId?: string;
  }): Promise<ForgeCheckoutPrResultDTO> {
    this.assertNotRateLimited();
    const project = this.repos.projects.getById(input.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${input.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const provider = await this.detectProvider(project.rootPath);
    const viewArgs =
      provider === "gitlab"
        ? ["glab", "mr", "view", String(input.prNumber), "-F", "json"]
        : [
            "gh",
            "pr",
            "view",
            String(input.prNumber),
            "--json",
            "number,url,headRefName,isCrossRepository,headRepositoryOwner,baseRefName",
          ];
    const metaRes = await this.runCmd(viewArgs, project.rootPath);
    if (this.checkAndTripRateLimit(metaRes) || metaRes.exitCode !== 0) {
      throw new AnnaRpcError(
        "INTERNAL_ERROR",
        `Failed to inspect PR #${input.prNumber}: ${metaRes.stderr || metaRes.stdout}`,
        JSON_RPC_ERRORS.INTERNAL_ERROR,
      );
    }

    let headBranch = `pr-${input.prNumber}`;
    let url: string | null = null;
    let isFork = false;
    try {
      const meta = JSON.parse(metaRes.stdout) as Record<string, unknown>;
      if (typeof meta.headRefName === "string" && meta.headRefName) headBranch = meta.headRefName;
      if (typeof meta.source_branch === "string" && meta.source_branch) headBranch = meta.source_branch;
      if (typeof meta.url === "string") url = meta.url;
      if (typeof meta.web_url === "string") url = meta.web_url;
      if (provider === "gitlab") {
        if (
          typeof meta.source_project_id === "number" &&
          typeof meta.target_project_id === "number"
        ) {
          isFork = meta.source_project_id !== meta.target_project_id;
        } else {
          // Fail-closed when GitLab project ids are missing
          isFork = true;
        }
      } else {
        // GitHub fail-closed: only treat as non-fork when `isCrossRepository` is explicitly `false`
        isFork = meta.isCrossRepository !== false;
      }
    } catch {
      // Fail-closed: if metadata cannot be parsed, treat as untrusted fork!
      isFork = true;
    }

    // Fetch PR ref safely without running hooks (P0-07: check exitCode strictly!)
    const prLocalBranch = `anna-pr-${input.prNumber}`;
    const fetchRef =
      provider === "gitlab"
        ? `merge-requests/${input.prNumber}/head:refs/heads/${prLocalBranch}`
        : `pull/${input.prNumber}/head:refs/heads/${prLocalBranch}`;
    const fetchRes = await this.runCmd(["git", "fetch", "origin", "--", fetchRef], project.rootPath);
    if (fetchRes.exitCode !== 0) {
      throw new AnnaRpcError(
        "INTERNAL_ERROR",
        `Failed to fetch PR #${input.prNumber} ref: ${fetchRes.stderr || fetchRes.stdout}`,
        JSON_RPC_ERRORS.INTERNAL_ERROR,
      );
    }

    const automationLocked = isFork;
    const lockReason = isFork
      ? `External Fork PR #${input.prNumber}: repo automation scripts (anna.yaml setup/teardown/verify & .anna/*) are mandatorily locked to prevent untrusted code execution.`
      : null;

    // P0-07: Spawn an isolated worktree checked out on `anna-pr-<N>` with persistent `automationLocked`!
    // Ensure built-in profiles are seeded so cold DB never fails with NOT_FOUND on `prof_pr_reviewer`.
    let subAgentId: string | null = null;
    let worktreePath: string | null = null;
    if (this.lifecycle) {
      const requestedProfileId = input.profileId ?? "role_reviewer";
      const resolved = resolveUnifiedRoleOrProfile(this.repos, requestedProfileId);
      const sa = await this.lifecycle.spawnSubAgent({
        projectId: project.id,
        code: `PR-${input.prNumber}`,
        taskTitle: `评审 PR #${input.prNumber}${isFork ? " [Fork 安全锁]" : ""}`,
        isolationMode: "worktree",
        customBranch: prLocalBranch,
        automationLocked,
        ...(resolved
          ? {
              ...(resolved.roleId ? { roleId: resolved.roleId } : {}),
              profileId: resolved.id,
            }
          : {}),
        autoStart: false,
      });
      subAgentId = sa.id;
      worktreePath = sa.worktreePath;
    }

    return {
      provider,
      prNumber: input.prNumber,
      url,
      headBranch,
      isFork,
      automationLocked,
      lockReason,
      worktreePath,
      subAgentId,
    };
  }

  /**
   * 5-Fold Safe Archive Gate after PR merge:
   * 1) PR state verified MERGED
   * 2) Worktree working tree clean (no uncommitted edits)
   * 3) Zero unpushed local commits
   * 4) Ownership valid & Worker not currently running
   * 5) URL/PR idempotency (already archived -> idempotent success)
   */
  public async safeArchiveMergedPr(input: {
    projectId: string;
    subAgentId: string;
    prNumber: number;
    prUrl?: string;
  }): Promise<ForgeSafeArchiveResultDTO> {
    this.assertNotRateLimited();
    const project = this.repos.projects.getById(input.projectId);
    const sa = this.repos.subAgents.getById(input.subAgentId);
    if (!project || !sa) {
      throw new AnnaRpcError("NOT_FOUND", "Project or SubAgent not found", JSON_RPC_ERRORS.NOT_FOUND);
    }

    // Check 5: Already archived -> idempotent success ONLY if ownership matches!
    if (sa.projectId !== project.id) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        `Sub-agent ${sa.id} does not belong to project ${project.id}`,
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }
    if (sa.archivedAt != null || sa.status === "archived") {
      return {
        archived: true,
        idempotent: true,
        prNumber: input.prNumber,
        prState: "MERGED",
        checks: {
          prMerged: true,
          workingTreeClean: true,
          noUnpushedCommits: true,
          ownershipValid: true,
          idempotentUrlMatch: true,
        },
        blockedReasons: [],
      };
    }

    const provider = await this.detectProvider(project.rootPath);
    const viewArgs =
      provider === "gitlab"
        ? ["glab", "mr", "view", String(input.prNumber), "-F", "json"]
        : ["gh", "pr", "view", String(input.prNumber), "--json", "state,url,headRefName"];
    const metaRes = await this.runCmd(viewArgs, project.rootPath);
    this.checkAndTripRateLimit(metaRes);

    let prState = "UNKNOWN";
    let fetchedUrl = "";
    let fetchedHeadBranch = "";
    try {
      const meta = JSON.parse(metaRes.stdout) as {
        state?: string;
        url?: string;
        web_url?: string;
        headRefName?: string;
        source_branch?: string;
      };
      prState = String(meta.state ?? "UNKNOWN").toUpperCase();
      fetchedUrl = String(meta.url ?? meta.web_url ?? "");
      fetchedHeadBranch = String(meta.headRefName ?? meta.source_branch ?? "").trim();
    } catch {
      prState = "UNKNOWN";
    }

    const prMerged = prState === "MERGED";
    const branchMatches =
      Boolean(sa.branch) &&
      sa.branch !== "(direct)" &&
      (!fetchedHeadBranch ||
        sa.branch === fetchedHeadBranch ||
        sa.branch === `anna-pr-${input.prNumber}`);
    const ownershipValid = sa.projectId === project.id && sa.status !== "running" && branchMatches;
    const idempotentUrlMatch = !input.prUrl || !fetchedUrl || input.prUrl.trim() === fetchedUrl.trim();

    const cwd = sa.worktreePath || project.rootPath;
    const statusRes = await this.runCmd(["git", "status", "--porcelain"], cwd);
    const workingTreeClean = statusRes.exitCode === 0 && statusRes.stdout.trim().length === 0;

    // P1-13: Fail-Closed when upstream tracking branch is missing (rev-list exits non-zero -> unverified!)
    const unpushedRes = await this.runCmd(["git", "rev-list", "@{u}..HEAD", "--count"], cwd);
    const noUnpushedCommits =
      unpushedRes.exitCode === 0 && Number(unpushedRes.stdout.trim() || "0") === 0;

    const blockedReasons: string[] = [];
    if (!prMerged) blockedReasons.push(`PR #${input.prNumber} state is '${prState}', not MERGED`);
    if (!workingTreeClean) blockedReasons.push("Worktree has uncommitted local changes");
    if (!noUnpushedCommits) blockedReasons.push("Worktree has unpushed local commits or no upstream tracking branch");
    if (!ownershipValid) blockedReasons.push("Sub-agent ownership/branch mismatch or still running");
    if (!idempotentUrlMatch) blockedReasons.push("PR URL does not match target PR metadata");

    if (blockedReasons.length > 0) {
      return {
        archived: false,
        idempotent: false,
        prNumber: input.prNumber,
        prState,
        checks: {
          prMerged,
          workingTreeClean,
          noUnpushedCommits,
          ownershipValid,
          idempotentUrlMatch,
        },
        blockedReasons,
      };
    }

    // All 5 safety gates passed -> archive cleanly (reclaiming worktree via LifecycleService when available)!
    const nowMs = this.now();
    if (this.lifecycle) {
      this.repos.subAgents.update(sa.id, { status: "ok", merged: true });
      await this.lifecycle.archiveSubAgent(sa.id);
    } else {
      this.repos.subAgents.update(sa.id, {
        status: "ok",
        merged: true,
        archivedAt: nowMs,
      });
    }
    return {
      archived: true,
      idempotent: false,
      prNumber: input.prNumber,
      prState,
      checks: {
        prMerged,
        workingTreeClean,
        noUnpushedCommits,
        ownershipValid,
        idempotentUrlMatch,
      },
      blockedReasons: [],
    };
  }
}
