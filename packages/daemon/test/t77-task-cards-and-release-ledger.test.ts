import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAnnaGlobalStateUpdate, buildAnnaGlobalSystemPrompt } from "../src/harness/prompt-builder.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

async function callAnnaMcpTool(
  httpUrl: string,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ isError?: boolean; data: unknown }> {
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
      params: { name: toolName, arguments: args },
    }),
  });
  const text = await res.text();
  const dataLine = text
    .split(/\r?\n/)
    .find((l) => l.startsWith("data:"))
    ?.slice(5)
    .trim();
  const payload = JSON.parse(dataLine ?? text) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
    error?: { message?: string };
  };
  if (payload.error) return { isError: true, data: payload.error };
  const rawText = payload.result?.content?.[0]?.text ?? "{}";
  let parsed: unknown = rawText;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    // keep raw string
  }
  return { isError: payload.result?.isError, data: parsed };
}

describe("T77: Briefing V2 task_cards ledger, hot-reuse lineage & Release Commit-on-Success settlement", () => {
  test("T77.1: 1 card = 1 round (rework reuses C-001; post-merge warm reuse allocates C-002 with fromCardId)", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "BriefingV2Repo");
      const { project } = await client.call("project.create", {
        name: "BriefingV2Repo",
        rootPath: repoDir,
      });

      // Set multi-channel config for channel inference testing
      await client.call("project.setReleaseChannels", {
        projectId: project.id,
        channels: ["desktop", "mobile"],
      });

      // Spawn worker → creates C-001
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "FE-V2",
        taskTitle: "Implement Briefing V2 cards",
        specMd: "Add V2 card UI",
        checklist: ["Build card row", "Wire toggle"],
        autoStart: false,
      });

      const list1 = await client.call("taskCard.list", { projectId: project.id });
      expect(list1.cards).toHaveLength(1);
      const c1 = list1.cards[0]!;
      expect(c1.code).toBe("C-001");
      expect(c1.status).toBe("running");
      expect(c1.items).toHaveLength(2);

      // Make a commit inside worktree affecting desktop channel
      mkdirSync(join(sa.worktreePath, "apps", "desktop"), { recursive: true });
      writeFileSync(join(sa.worktreePath, "apps", "desktop", "v2.ts"), "export const v2 = 1;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat(desktop): add v2"]);

      // Submit handoff → C-001 enters review with feedbackMd & affectedChannels=['desktop']
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa.id,
        summaryMd: "Round 1 completed cleanly",
        changedFiles: ["apps/desktop/v2.ts"],
        verifyPassed: true,
      });
      const afterHandoff = await client.call("taskCard.get", { cardId: c1.id });
      expect(afterHandoff.card.status).toBe("review");
      expect(afterHandoff.card.feedbackMd).toBe("Round 1 completed cleanly");
      expect(afterHandoff.card.affectedChannels).toEqual(["desktop"]);

      // Rework on same worker → MUST reuse C-001 (NOT allocate C-002!)
      const projRec = env.daemon.repos.projects.getById(project.id)!;
      const reworked = env.daemon.taskCardService.onWorkerDispatched({
        project: projRec,
        subAgent: env.daemon.repos.subAgents.getById(sa.id)!,
        titleHint: "Fix padding",
      });
      expect(reworked.id).toBe(c1.id);
      expect(reworked.code).toBe("C-001");
      expect(reworked.status).toBe("running");

      // Merge keepWarm → seals C-001 into merged_unreleased
      const mergeRes = await env.daemon.mergePipeline.executeMerge(sa.id, {
        skipVerify: true,
        keepWarm: true,
      });
      expect(mergeRes.merged).toBe(true);
      expect(mergeRes.keptWarm).toBe(true);

      const sealedC1 = await client.call("taskCard.get", { cardId: c1.id });
      expect(sealedC1.card.status).toBe("merged_unreleased");
      expect(sealedC1.card.mergedCommit).toBeTruthy();
      expect(sealedC1.card.changedFiles).toContain("apps/desktop/v2.ts");
      expect(sealedC1.card.affectedChannels).toEqual(["desktop"]);
      expect(sealedC1.card.items.every((i) => i.checked)).toBe(true);

      // Dispatch Round 2 on SAME warm worker slot → allocates C-002 linked to C-001, C-001 preserved!
      const c2 = env.daemon.taskCardService.onWorkerDispatched({
        project: projRec,
        subAgent: env.daemon.repos.subAgents.getById(sa.id)!,
        titleHint: "Add mobile release support",
      });
      expect(c2.code).toBe("C-002");
      expect(c2.fromCardId).toBe(c1.id);
      expect(c2.status).toBe("running");

      const list2 = await client.call("taskCard.list", { projectId: project.id });
      expect(list2.cards).toHaveLength(2);
      expect(list2.cards.map((c) => c.code).sort()).toEqual(["C-001", "C-002"]);

      // Non-code direct worker auto-archives when ANNA marks checklist done
      const researchSa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "RES-1",
        isolationMode: "direct",
        taskTitle: "Architecture research",
        checklist: ["Audit memory usage"],
        autoStart: false,
      });
      const resCards = (await client.call("taskCard.list", { projectId: project.id })).cards;
      const c3 = resCards.find((c) => c.subAgentId === researchSa.id)!;
      expect(c3.kind).toBe("research");
      env.daemon.lifecycleService.updateSubAgentChecklist({
        subAgentId: researchSa.id,
        actor: "anna",
        updates: [{ id: researchSa.checklist![0]!.id, status: "done" }],
      });
      const c3After = (await client.call("taskCard.get", { cardId: c3.id })).card;
      expect(c3After.status).toBe("archived");
      expect(c3After.archivedAt).not.toBeNull();
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T77.2: Git watermark reconciliation, untracked commit detection, Commit-on-Success zero-rollback & MCP anna_manage_release", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "ReleaseLedgerRepo");
      const { project } = await client.call("project.create", {
        name: "ReleaseLedgerRepo",
        rootPath: repoDir,
      });

      // Merge two cards C-001 (feature) and C-002 (docs-only)
      const sa1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-FEAT",
        taskTitle: "Core engine feature",
        checklist: ["Add core feature"],
        autoStart: false,
      });
      writeFileSync(join(sa1.worktreePath, "feature.ts"), "export const feat = 42;\n", "utf8");
      await execGit(sa1.worktreePath, ["add", "."]);
      await execGit(sa1.worktreePath, ["commit", "-m", "feat: core feature"]);
      await env.daemon.mergePipeline.executeMerge(sa1.id, { skipVerify: true, keepWarm: true });

      const sa2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-CONFIG",
        taskTitle: "Update non-release helper config",
        checklist: ["Update config"],
        autoStart: false,
      });
      writeFileSync(join(sa2.worktreePath, "dev-helper.json"), "{\"dev\":true}\n", "utf8");
      await execGit(sa2.worktreePath, ["add", "."]);
      await execGit(sa2.worktreePath, ["commit", "-m", "chore: add dev helper config"]);
      await env.daemon.mergePipeline.executeMerge(sa2.id, { skipVerify: true, keepWarm: true });

      // Direct untracked commit on main (outside any Worker card)
      writeFileSync(join(repoDir, "hotfix.txt"), "hotfix\n", "utf8");
      await execGit(repoDir, ["add", "hotfix.txt"]);
      await execGit(repoDir, ["commit", "-m", "chore: direct hotfix commit"]);

      // Preview reconciles Git watermark: includes C-001 & C-002 AND detects the untracked direct commit!
      const preview = await client.call("release.preview", { projectId: project.id });
      expect(preview.canRelease).toBe(true);
      expect(preview.cards.map((c) => c.code)).toEqual(["C-001", "C-002"]);
      expect(preview.untrackedCommits.some((u) => u.subject.includes("direct hotfix commit"))).toBe(true);
      expect(preview.configuredChannels).toEqual([]); // single-channel repo hides channels

      // Exempt docs card C-002 (免发版归档)
      const c2 = preview.cards.find((c) => c.code === "C-002")!;
      const exemptRes = await client.call("taskCard.archiveExempt", {
        cardId: c2.id,
        reason: "纯文档改动免发版",
      });
      expect(exemptRes.card.status).toBe("archived");

      // Commit-on-Success failure test: bad artifact path → R-001 marked failed, C-001 stays merged_unreleased untouched!
      const failedRel = await client.call("release.confirm", {
        projectId: project.id,
        artifactPaths: [join(repoDir, "does-not-exist.bin")],
      });
      expect(failedRel.release.code).toBe("R-001");
      expect(failedRel.release.status).toBe("failed");
      expect(failedRel.archivedCardIds).toEqual([]);
      const c1StillPending = (await client.call("taskCard.get", { cardId: preview.cards[0]!.id })).card;
      expect(c1StillPending.status).toBe("merged_unreleased");

      // Now stage a valid artifact file and confirm release via MCP `anna_manage_release`!
      const artifactPath = join(repoDir, "dist-pkg.zip");
      writeFileSync(artifactPath, "fake-zip-payload-v1", "utf8");
      const mcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      // Mode A (batch_on_release) hard lock: unconfirmed MCP confirm must be blocked before packaging!
      const unconfirmedConfirm = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_release", {
        action: "confirm",
        projectId: project.id,
        summaryMd: "Should be blocked without user confirmation",
        artifactPaths: [artifactPath],
      });
      expect(unconfirmedConfirm.isError).toBe(true);
      expect((unconfirmedConfirm.data as { details?: { code?: string } })?.details?.code).toBe(
        "RELEASE_CONFIRMATION_REQUIRED",
      );

      // Explicit userConfirmed: true unlocks Mode A release confirm with auditable metadata
      const mcpConfirm = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_release", {
        action: "confirm",
        projectId: project.id,
        summaryMd: "Release R-002 verified",
        artifactPaths: [artifactPath],
        userConfirmed: true,
        confirmationNote: "T77.2 explicit user release confirmation",
      });
      expect(mcpConfirm.isError).toBeFalsy();
      const settled = mcpConfirm.data as { release: { id: string; code: string; status: string; artifacts: Array<{ verified: boolean; sha256?: string }> }; archivedCardIds: string[] };
      expect(settled.release.code).toBe("R-002");
      expect(settled.release.status).toBe("released");
      expect(settled.release.artifacts[0]?.verified).toBe(true);
      expect(settled.release.artifacts[0]?.sha256).toHaveLength(64);
      expect(settled.archivedCardIds).toEqual([preview.cards[0]!.id]);

      // C-001 is now released & linked to R-002
      const c1Released = (await client.call("taskCard.get", { cardId: preview.cards[0]!.id })).card;
      expect(c1Released.status).toBe("released");
      expect(c1Released.releaseId).toBe(settled.release.id);

      // Next preview has 0 pending cards & 0 untracked commits
      const previewAfter = await client.call("release.preview", { projectId: project.id });
      expect(previewAfter.cards).toHaveLength(0);
      expect(previewAfter.untrackedCommits).toHaveLength(0);
      expect(previewAfter.lastReleaseCode).toBe("R-002");

      // Prefix KV-Cache redline check: system prompt stays byte-identical; state_update has only compact count
      const sysA = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
      const sysB = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
      expect(sysA).toBe(sysB);
      const stateBlock = buildAnnaGlobalStateUpdate({
        projectsSummary: [
          {
            id: project.id,
            name: project.name,
            branch: "main",
            pendingDecisionsCount: 0,
            subAgentsCount: 1,
            costSpentUsd: 0,
            unreleasedCardsCount: 3,
          },
        ],
      });
      expect(stateBlock).toContain("unreleased=3");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  function writeFakePortableArtifacts(prebuiltDir: string, buildCommit: string, exePayload = "fake-anna-exe-v1") {
    const nshDir = join(prebuiltDir, "nsh");
    mkdirSync(nshDir, { recursive: true });
    writeFileSync(join(prebuiltDir, "ANNA.exe"), exePayload, "utf8");
    writeFileSync(join(nshDir, "annad.js"), "console.log('annad');\n", "utf8");
    writeFileSync(join(nshDir, "bundle.nshc"), "nshc-bytecode", "utf8");
    writeFileSync(join(nshDir, "app.json"), JSON.stringify({ name: "ANNA" }), "utf8");
    writeFileSync(join(nshDir, "capabilities.json"), JSON.stringify({}), "utf8");
    writeFileSync(
      join(nshDir, "build-meta.json"),
      JSON.stringify({ buildCommit, builtAt: new Date().toISOString() }, null, 2),
      "utf8",
    );
  }

  function writeFakePortablePackager(repoDir: string, mode: "success" | "fail" | "stale_commit") {
    const scriptsDir = join(repoDir, "scripts");
    mkdirSync(scriptsDir, { recursive: true });
    const ps1Path = join(scriptsDir, "package-portable.ps1");
    if (mode === "fail") {
      writeFileSync(
        ps1Path,
        [
          "param([switch]$Ready)",
          "$distDir = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..')).Path 'dist'",
          "New-Item -ItemType Directory -Force -Path $distDir | Out-Null",
          "Set-Content -Path (Join-Path $distDir '.packager-invoked') -Value 'fail'",
          "[Console]::Error.WriteLine('Simulated portable packaging failure')",
          "exit 1",
        ].join("\n"),
        "utf8",
      );
      return;
    }
    const commitExpr =
      mode === "stale_commit"
        ? "'0000stale'"
        : "(git -C $repo rev-parse --short HEAD).Trim()";
    writeFileSync(
      ps1Path,
      [
        "param([switch]$Ready)",
        "$ErrorActionPreference = 'Stop'",
        "$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path",
        "$distDir = Join-Path $repo 'dist'",
        "New-Item -ItemType Directory -Force -Path $distDir | Out-Null",
        "$outDir = if ($env:ANNA_PREBUILT_DIR) { $env:ANNA_PREBUILT_DIR } else { Join-Path $distDir 'portable-ready' }",
        "$nshDir = Join-Path $outDir 'nsh'",
        "New-Item -ItemType Directory -Force -Path $nshDir | Out-Null",
        `$commit = ${commitExpr}`,
        "Set-Content -Path (Join-Path $distDir '.packager-invoked') -Value $commit",
        "Set-Content -Path (Join-Path $outDir 'ANNA.exe') -Value ('built-exe-' + $commit)",
        "Set-Content -Path (Join-Path $nshDir 'annad.js') -Value 'annad-bundle'",
        "Set-Content -Path (Join-Path $nshDir 'bundle.nshc') -Value 'nshc-bundle'",
        "Set-Content -Path (Join-Path $nshDir 'app.json') -Value '{\"name\":\"ANNA\"}'",
        "Set-Content -Path (Join-Path $nshDir 'capabilities.json') -Value '{}'",
        "$meta = @{ buildCommit = $commit; builtAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') } | ConvertTo-Json",
        "Set-Content -Path (Join-Path $nshDir 'build-meta.json') -Value $meta",
      ].join("\n"),
      "utf8",
    );
  }

  test("T77.3: stale buildCommit or missing portable artifacts trigger automatic headless packaging before atomic settlement", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "AutoPackageRepo");
      writeFakePortablePackager(repoDir, "success");
      await execGit(repoDir, ["add", "scripts/package-portable.ps1"]);
      await execGit(repoDir, ["commit", "-m", "chore: add portable packager"]);

      const { project } = await client.call("project.create", {
        name: "AutoPackageRepo",
        rootPath: repoDir,
      });

      // Merge C-001 while dist/portable-ready still holds an outdated buildCommit
      const sa1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-PKG1",
        taskTitle: "Add feature 1",
        checklist: ["Implement feature 1"],
        autoStart: false,
      });
      writeFileSync(join(sa1.worktreePath, "f1.ts"), "export const f1 = 1;\n", "utf8");
      await execGit(sa1.worktreePath, ["add", "."]);
      await execGit(sa1.worktreePath, ["commit", "-m", "feat: feature 1"]);
      await env.daemon.mergePipeline.executeMerge(sa1.id, { skipVerify: true, keepWarm: true });

      const head1Short = (await execGit(repoDir, ["rev-parse", "--short", "HEAD"])).stdout.trim();
      const prebuiltDir = join(repoDir, "dist", "portable-ready");
      writeFakePortableArtifacts(prebuiltDir, "old0000", "stale-exe-bytes");

      const markerPath = join(repoDir, "dist", ".packager-invoked");
      expect(existsSync(markerPath)).toBe(false);

      // Confirm release: stale buildCommit MUST trigger auto-packaging and then settle R-001
      const rel1 = await client.call("release.confirm", { projectId: project.id });
      expect(existsSync(markerPath)).toBe(true);
      expect(rel1.release.code).toBe("R-001");
      expect(rel1.release.status).toBe("released");
      expect(rel1.release.artifacts).toHaveLength(1);
      expect(rel1.release.artifacts[0]?.verified).toBe(true);
      expect(rel1.release.artifacts[0]?.sha256).toHaveLength(64);
      expect(rel1.release.artifacts[0]?.reason).toBe(`commit=${head1Short}`);
      expect(rel1.archivedCardIds).toHaveLength(1);

      // Now remove dist/portable-ready completely, merge C-002, and confirm release: must rebuild from scratch
      rmSync(prebuiltDir, { recursive: true, force: true });
      rmSync(markerPath, { force: true });

      const sa2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-PKG2",
        taskTitle: "Add feature 2",
        checklist: ["Implement feature 2"],
        autoStart: false,
      });
      writeFileSync(join(sa2.worktreePath, "f2.ts"), "export const f2 = 2;\n", "utf8");
      await execGit(sa2.worktreePath, ["add", "."]);
      await execGit(sa2.worktreePath, ["commit", "-m", "feat: feature 2"]);
      await env.daemon.mergePipeline.executeMerge(sa2.id, { skipVerify: true, keepWarm: true });

      const head2Short = (await execGit(repoDir, ["rev-parse", "--short", "HEAD"])).stdout.trim();
      const rel2 = await client.call("release.confirm", { projectId: project.id });
      expect(existsSync(markerPath)).toBe(true);
      expect(rel2.release.code).toBe("R-002");
      expect(rel2.release.status).toBe("released");
      expect(rel2.release.artifacts[0]?.verified).toBe(true);
      expect(rel2.release.artifacts[0]?.reason).toBe(`commit=${head2Short}`);
      expect(rel2.archivedCardIds).toHaveLength(1);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T77.4: auto-packaging failure or post-package buildCommit mismatch aborts settlement (Commit-on-Success)", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "AutoPackageFailRepo");
      writeFakePortablePackager(repoDir, "fail");
      await execGit(repoDir, ["add", "scripts/package-portable.ps1"]);
      await execGit(repoDir, ["commit", "-m", "chore: add failing packager"]);

      const { project } = await client.call("project.create", {
        name: "AutoPackageFailRepo",
        rootPath: repoDir,
      });

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-FAIL",
        taskTitle: "Feature under failing build",
        checklist: ["Ship feature"],
        autoStart: false,
      });
      writeFileSync(join(sa.worktreePath, "feat.ts"), "export const ok = true;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: guarded feature"]);
      await env.daemon.mergePipeline.executeMerge(sa.id, { skipVerify: true, keepWarm: true });

      const cardsBefore = (await client.call("taskCard.list", { projectId: project.id })).cards;
      const c1 = cardsBefore[0]!;
      expect(c1.status).toBe("merged_unreleased");

      // Case 1: packager exits non-zero → R-001 fails, C-001 stays merged_unreleased untouched
      const failRes = await client.call("release.confirm", { projectId: project.id });
      expect(failRes.release.code).toBe("R-001");
      expect(failRes.release.status).toBe("failed");
      expect(failRes.release.errorMessage).toContain("Simulated portable packaging failure");
      expect(failRes.archivedCardIds).toEqual([]);
      expect((await client.call("taskCard.get", { cardId: c1.id })).card.status).toBe("merged_unreleased");

      // Case 2: packager exits 0 but leaves stale buildCommit → secondary check rejects settlement
      writeFakePortablePackager(repoDir, "stale_commit");
      const mismatchRes = await client.call("release.confirm", { projectId: project.id });
      expect(mismatchRes.release.code).toBe("R-002");
      expect(mismatchRes.release.status).toBe("failed");
      expect(mismatchRes.release.errorMessage).toContain("buildCommit");
      expect(mismatchRes.archivedCardIds).toEqual([]);
      expect((await client.call("taskCard.get", { cardId: c1.id })).card.status).toBe("merged_unreleased");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T77.5: fresh prebuilt buildCommit matching HEAD skips re-packaging and settles directly", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "FreshPrebuiltRepo");
      // Install a failing packager so if it were accidentally invoked, the release would fail
      writeFakePortablePackager(repoDir, "fail");
      await execGit(repoDir, ["add", "scripts/package-portable.ps1"]);
      await execGit(repoDir, ["commit", "-m", "chore: add packager guard"]);

      const { project } = await client.call("project.create", {
        name: "FreshPrebuiltRepo",
        rootPath: repoDir,
      });

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-FRESH",
        taskTitle: "Already built change",
        checklist: ["Commit code"],
        autoStart: false,
      });
      writeFileSync(join(sa.worktreePath, "fresh.ts"), "export const fresh = true;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: fresh prebuilt"]);
      await env.daemon.mergePipeline.executeMerge(sa.id, { skipVerify: true, keepWarm: true });

      const headShort = (await execGit(repoDir, ["rev-parse", "--short", "HEAD"])).stdout.trim();
      writeFakePortableArtifacts(join(repoDir, "dist", "portable-ready"), headShort, "fresh-anna-exe");

      const markerPath = join(repoDir, "dist", ".packager-invoked");
      const res = await client.call("release.confirm", { projectId: project.id });
      expect(existsSync(markerPath)).toBe(false);
      expect(res.release.code).toBe("R-001");
      expect(res.release.status).toBe("released");
      expect(res.release.artifacts[0]?.verified).toBe(true);
      expect(res.release.artifacts[0]?.sha256).toHaveLength(64);
      expect(res.release.artifacts[0]?.reason).toBe(`commit=${headShort}`);
      expect(res.archivedCardIds).toHaveLength(1);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T77.6: plain project without package-portable.ps1 or packageCmd settles without false block & boot reconciles stale packaging rows", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "PlainProjectRepo");
      const { project } = await client.call("project.create", {
        name: "PlainProjectRepo",
        rootPath: repoDir,
      });

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-PLAIN",
        taskTitle: "Plain project change",
        checklist: ["Add readme"],
        autoStart: false,
      });
      writeFileSync(join(sa.worktreePath, "app.ts"), "export const plain = 1;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: plain repo change"]);
      await env.daemon.mergePipeline.executeMerge(sa.id, { skipVerify: true, keepWarm: true });

      const res = await client.call("release.confirm", { projectId: project.id });
      expect(res.release.code).toBe("R-001");
      expect(res.release.status).toBe("released");
      expect(res.archivedCardIds).toHaveLength(1);

      // Simulate an orphaned packaging row from a crashed process and verify boot cleanup
      const { seq, code } = env.daemon.repos.projects.allocateReleaseSeq(project.id);
      const stranded = env.daemon.repos.releases.create({
        projectId: project.id,
        seq,
        code,
        status: "packaging",
        targetCommit: res.release.targetCommit,
      });
      const reconciled = env.daemon.releaseService.reconcileStalePackagingReleasesOnBoot();
      expect(reconciled).toBe(1);
      const after = env.daemon.repos.releases.getById(stranded.id)!;
      expect(after.status).toBe("failed");
      expect(after.errorMessage).toContain("Daemon restarted");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);
});
