import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseSkillFrontmatter, type WorkspaceSnapshotDTO } from "@anna/shared";
import { SkillsService } from "../src/cli-supply/skills-service.ts";
import {
  mountWorktreeManagedSkills,
  unlinkWorktreeManagedSkills,
} from "../src/cli-supply/skill-sync-engine.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { runMigrationsAndSeed } from "../src/db/schema.ts";
import {
  MOBILE_SNAPSHOT_TARGET_BYTES,
  slimWorkspaceSnapshotForMobile,
  snapshotByteSize,
} from "../src/remote/mobile-snapshot.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

async function callMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: Record<string, unknown> }> {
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
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text: string }> };
  };
  const text = body.result?.content?.[0]?.text ?? "{}";
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { isError: Boolean(body.result?.isError), data };
}

async function listMcpTools(httpUrl: string, token: string): Promise<string[]> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });
  const body = (await res.json()) as {
    result?: { tools?: Array<{ name: string }> };
  };
  return (body.result?.tools ?? []).map((t) => t.name);
}

function buildStoredZipBuffer(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, "utf8");
    const dataBuf = Buffer.from(item.content, "utf8");

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8); // store
    lh.writeUInt32LE(dataBuf.length, 18);
    lh.writeUInt32LE(dataBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, dataBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function createTestZip(zipPath: string, entries: Array<{ name: string; content: string }>): Promise<void> {
  writeFileSync(zipPath, buildStoredZipBuffer(entries));
}

describe("T84: Skills Manager Store, NTFS Junction Truth Table, 3-Tier Hot Reload & anna_manage_skills MCP", () => {
  test("T84.1: Block-scalar YAML frontmatter parser handles >, >-, |-, quotes, continuations, metadata & fallback with 0% corruption", () => {
    const foldedStrip = `---
name: agent-reach
description: >-
  Read public content across platforms:
  search, inspect posts, and fetch transcripts.
metadata:
  short-description: Cross-platform reader
  version: "1.6.1"
tags: [research, web]
---

# Body
Hello world.`;

    const p1 = parseSkillFrontmatter(foldedStrip, "fallback");
    expect(p1.name).toBe("agent-reach");
    expect(p1.description).toBe(
      "Read public content across platforms: search, inspect posts, and fetch transcripts.",
    );
    expect(p1.description.startsWith(">")).toBe(false);
    expect(p1.shortDescription).toBe("Cross-platform reader");
    expect(p1.version).toBe("1.6.1");
    expect(p1.tags).toEqual(["research", "web"]);

    const literalBlock = `---
name: "quoted:name"
description: |-
  Line one instructions.
  Line two instructions.
---
Body`;
    const p2 = parseSkillFrontmatter(literalBlock, "fb");
    expect(p2.name).toBe("quoted:name");
    expect(p2.description).toBe("Line one instructions.\nLine two instructions.");

    const indentedContinuation = `---
name: cont-skill
description: First line summary
  continued on second line
  and third line.
---
Body`;
    const p3 = parseSkillFrontmatter(indentedContinuation, "fb");
    expect(p3.description).toBe("First line summary continued on second line and third line.");

    const noFrontmatter = `# Heading\n\nPlain paragraph fallback summary for body-only skill.\n`;
    const p4 = parseSkillFrontmatter(noFrontmatter, "plain-skill");
    expect(p4.hasFrontmatter).toBe(false);
    expect(p4.name).toBe("plain-skill");
    expect(p4.description).toBe("Plain paragraph fallback summary for body-only skill.");
  });

  test("T84.2: Cross-CLI NTFS junction truth table isolates agy/codex/opencode cleanly and never overwrites unmanaged physical folders", async () => {
    const tempRoot = createTempDir("anna-t84-sync-");
    const dbPath = join(tempRoot, "anna.sqlite");
    const fakeHome = join(tempRoot, "home");
    const skillsDir = join(fakeHome, ".anna", "skills");
    mkdirSync(skillsDir, { recursive: true });

    const sqlite = new AnnaSqlite(dbPath);
    const repos = createRepositories(sqlite);
    const svc = new SkillsService(repos, {
      skillsDir,
      annaHome: join(fakeHome, ".anna"),
      userHomeOverride: fakeHome,
    });

    try {
      const cliDirs = svc.getCliDirs();
      // 1. Create managed skill targeting all 3 active CLIs (agy + codex + opencode)
      const { created } = await svc.createSkill({
        slug: "matrix-skill",
        name: "matrix-skill",
        description: "Tests zero-leakage junction matrix across CLIs.",
        bodyMd: "# Matrix Skill\nFollow instructions.",
        cliTargets: ["antigravity", "codex", "opencode"],
      });

      expect(existsSync(join(cliDirs.agentsHub, "matrix-skill", "SKILL.md"))).toBe(true);
      expect(lstatSync(join(cliDirs.agentsHub, "matrix-skill")).isSymbolicLink()).toBe(true);
      expect(existsSync(join(cliDirs.agyOnly, "matrix-skill"))).toBe(false);
      expect(existsSync(join(cliDirs.codexOnly, "matrix-skill"))).toBe(false);
      expect(existsSync(join(cliDirs.opencodeOnly, "matrix-skill", "SKILL.md"))).toBe(true);

      // 2. Switch to agy-only -> agentsHub removed, agyOnly created, codex/opencode absent
      await svc.updateSkill({ skillId: created.id, cliTargets: ["antigravity"] });
      expect(existsSync(join(cliDirs.agentsHub, "matrix-skill"))).toBe(false);
      expect(existsSync(join(cliDirs.agyOnly, "matrix-skill", "SKILL.md"))).toBe(true);
      expect(existsSync(join(cliDirs.codexOnly, "matrix-skill"))).toBe(false);
      expect(existsSync(join(cliDirs.opencodeOnly, "matrix-skill"))).toBe(false);

      // 3. Switch to codex-only -> agyOnly removed, codexOnly created
      await svc.updateSkill({ skillId: created.id, cliTargets: ["codex"] });
      expect(existsSync(join(cliDirs.agyOnly, "matrix-skill"))).toBe(false);
      expect(existsSync(join(cliDirs.codexOnly, "matrix-skill", "SKILL.md"))).toBe(true);

      // 4. Switch to opencode-only -> codexOnly removed, opencodeOnly created
      await svc.updateSkill({ skillId: created.id, cliTargets: ["opencode"] });
      expect(existsSync(join(cliDirs.codexOnly, "matrix-skill"))).toBe(false);
      expect(existsSync(join(cliDirs.opencodeOnly, "matrix-skill", "SKILL.md"))).toBe(true);

      // 5. Disable -> all global managed junctions removed
      await svc.updateSkill({ skillId: created.id, enabled: false });
      expect(existsSync(join(cliDirs.agentsHub, "matrix-skill"))).toBe(false);
      expect(existsSync(join(cliDirs.agyOnly, "matrix-skill"))).toBe(false);
      expect(existsSync(join(cliDirs.codexOnly, "matrix-skill"))).toBe(false);
      expect(existsSync(join(cliDirs.opencodeOnly, "matrix-skill"))).toBe(false);

      // 6. Iron rule: NEVER overwrite or delete an unmanaged physical directory in target CLI slot!
      const unmanagedDir = join(cliDirs.agentsHub, "user-owned");
      mkdirSync(unmanagedDir, { recursive: true });
      writeFileSync(join(unmanagedDir, "SKILL.md"), "---\nname: user-owned\ndescription: mine\n---\nKeep me", "utf8");
      writeFileSync(join(unmanagedDir, "USER_NOTE.txt"), "do not delete", "utf8");

      await svc.createSkill({
        slug: "user-owned",
        name: "user-owned",
        description: "Managed version conflicting with unmanaged physical slot",
        bodyMd: "# Managed",
        cliTargets: ["antigravity", "codex"],
      });

      // Physical directory must remain intact (not symlinked, USER_NOTE.txt still present)
      expect(lstatSync(unmanagedDir).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(unmanagedDir, "USER_NOTE.txt"), "utf8")).toBe("do not delete");
      const snap = svc.getCatalog({ forceRefresh: true });
      const entry = snap.entries.find((e) => e.slug === "user-owned" && e.managed)!;
      expect(entry.healthIssues.some((h) => h.code === "unmanaged_conflict")).toBe(true);
    } finally {
      svc.dispose();
      sqlite.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T84.3: Detects broken junctions, adopts legacy .claude + dedupes duplicates, enforces READ_ONLY_SKILL & soft-deletes to .trash", async () => {
    const tempRoot = createTempDir("anna-t84-adopt-");
    const fakeHome = join(tempRoot, "home");
    const skillsDir = join(fakeHome, ".anna", "skills");
    mkdirSync(skillsDir, { recursive: true });

    const sqlite = new AnnaSqlite(join(tempRoot, "anna.sqlite"));
    const repos = createRepositories(sqlite);
    const svc = new SkillsService(repos, {
      skillsDir,
      annaHome: join(fakeHome, ".anna"),
      userHomeOverride: fakeHome,
    });

    try {
      const cliDirs = svc.getCliDirs();

      // 1. Broken junction detection
      mkdirSync(cliDirs.claudeLegacy, { recursive: true });
      const missingTarget = join(tempRoot, "vanished-target");
      mkdirSync(missingTarget, { recursive: true });
      const brokenLink = join(cliDirs.claudeLegacy, "tabbit-broken");
      symlinkSync(missingTarget, brokenLink, process.platform === "win32" ? "junction" : "dir");
      rmSync(missingTarget, { recursive: true, force: true });

      // 2. Duplicate identical physical copies across agentsHub + opencodeOnly + claudeLegacy
      const dupContent = "---\nname: dup-svg\ndescription: >-\n  Identical multi-copy skill.\n---\nBody text";
      for (const dir of [cliDirs.agentsHub, cliDirs.opencodeOnly, cliDirs.claudeLegacy]) {
        const sub = join(dir, "dup-svg");
        mkdirSync(sub, { recursive: true });
        writeFileSync(join(sub, "SKILL.md"), dupContent, "utf8");
        writeFileSync(join(sub, "asset.bin"), "x".repeat(4096), "utf8");
      }

      // 3. Legacy .claude-only skill
      const legacyDir = join(cliDirs.claudeLegacy, "old-claude-skill");
      mkdirSync(legacyDir, { recursive: true });
      writeFileSync(
        join(legacyDir, "SKILL.md"),
        "---\nname: old-claude-skill\ndescription: Only in legacy .claude\n---\nHello",
        "utf8",
      );

      // 4. Builtin read-only skill
      const builtinDir = join(cliDirs.builtinAgy, "sys-builtin");
      mkdirSync(builtinDir, { recursive: true });
      writeFileSync(
        join(builtinDir, "SKILL.md"),
        "---\nname: sys-builtin\ndescription: Builtin skill\n---\nImmutable",
        "utf8",
      );

      const diag = svc.doctor();
      expect(diag.brokenJunctions.some((e) => e.slug === "tabbit-broken")).toBe(true);
      expect(diag.duplicates.some((e) => e.slug === "dup-svg")).toBe(true);
      expect(diag.legacyClaudeOnly.some((e) => e.slug === "old-claude-skill")).toBe(true);

      // Adopt & dedupe dup-svg -> canonical in ~/.anna/skills/dup-svg, agentsHub & opencodeOnly become junctions
      const dupEntry = svc.findEntry("dup-svg")!;
      const adopted = await svc.adoptExternal({ skillId: dupEntry.id, dedupeDuplicates: true });
      expect(adopted.adopted.managed).toBe(true);
      expect(adopted.reclaimedBytes).toBeGreaterThan(0);
      expect(lstatSync(join(cliDirs.agentsHub, "dup-svg")).isSymbolicLink()).toBe(true);
      expect(lstatSync(join(cliDirs.opencodeOnly, "dup-svg")).isSymbolicLink()).toBe(true);

      // Builtin read-only delete & body edit are blocked with READ_ONLY_SKILL
      const builtinEntry = svc.findEntry("sys-builtin")!;
      await expect(svc.deleteSkill(builtinEntry.id)).rejects.toThrow("READ_ONLY_SKILL");
      await expect(svc.updateSkill({ skillId: builtinEntry.id, bodyMd: "hack" })).rejects.toThrow(
        "READ_ONLY_SKILL",
      );

      // Soft-delete managed skill moves to .trash and unlinks junctions
      const del = await svc.deleteSkill(adopted.adopted.id);
      expect(existsSync(del.trashPath)).toBe(true);
      expect(existsSync(join(cliDirs.agentsHub, "dup-svg"))).toBe(false);
    } finally {
      svc.dispose();
      sqlite.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T84.4: Supports local dir / single SKILL.md / ZIP import (with Zip-Slip block), custom groups & multi-tags CRUD", async () => {
    const tempRoot = createTempDir("anna-t84-import-");
    const fakeHome = join(tempRoot, "home");
    const skillsDir = join(fakeHome, ".anna", "skills");
    mkdirSync(skillsDir, { recursive: true });

    const sqlite = new AnnaSqlite(join(tempRoot, "anna.sqlite"));
    const repos = createRepositories(sqlite);
    const svc = new SkillsService(repos, {
      skillsDir,
      annaHome: join(fakeHome, ".anna"),
      userHomeOverride: fakeHome,
    });

    try {
      // 1. Single SKILL.md import
      const singleMdPath = join(tempRoot, "standalone-helper.md");
      writeFileSync(
        singleMdPath,
        "---\nname: standalone-helper\ndescription: Imported from a single markdown file\n---\n# Steps\n1. Run.",
        "utf8",
      );
      const mdImp = await svc.importSkills({ sourceKind: "skill_md", source: singleMdPath });
      expect(mdImp.imported).toHaveLength(1);
      expect(mdImp.imported[0]!.slug).toBe("standalone-helper");

      // 2. Custom groups CRUD + multi-tags CRUD
      const g1 = svc.createGroup({ name: "Frontend", color: "#88c0d0" });
      const g2 = svc.updateGroup({ groupId: g1.group.id, name: "UI Engineering" });
      expect(g2.group.name).toBe("UI Engineering");

      await svc.updateSkill({
        skillId: mdImp.imported[0]!.id,
        groupId: g1.group.id,
        tags: ["ui", "react", "UI"], // deduplicated case-insensitively
      });
      const updated = svc.findEntry("standalone-helper")!;
      expect(updated.groupId).toBe(g1.group.id);
      expect(updated.tags).toEqual(["ui", "react"]);

      // Deleting group clears groupId on members without deleting skills
      svc.deleteGroup(g1.group.id);
      expect(svc.findEntry("standalone-helper")!.groupId).toBeNull();

      // 3. Valid ZIP import + Zip-Slip rejection (Windows .NET ZipArchive)
      if (process.platform === "win32") {
        const goodZip = join(tempRoot, "good-skill.zip");
        await createTestZip(goodZip, [
          {
            name: "zip-pack/SKILL.md",
            content: "---\nname: zip-pack\ndescription: Packaged in zip\n---\n# Zip Skill",
          },
        ]);
        const zipImp = await svc.importSkills({ sourceKind: "zip", source: goodZip });
        expect(zipImp.imported.some((e) => e.slug === "zip-pack")).toBe(true);

        const evilZip = join(tempRoot, "evil-slip.zip");
        await createTestZip(evilZip, [
          { name: "../escaped.txt", content: "pwned" },
        ]);
        await expect(
          svc.previewImport({ sourceKind: "zip", source: evilZip }),
        ).rejects.toThrow("Zip-Slip");
      }
    } finally {
      svc.dispose();
      sqlite.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T84.5: 3-tier hot-reload preserves catalogHash on body-only edits, updates on index changes, and releases 100% of watchers when lease ends", async () => {
    const tempRoot = createTempDir("anna-t84-hot-");
    const fakeHome = join(tempRoot, "home");
    const skillsDir = join(fakeHome, ".anna", "skills");
    mkdirSync(skillsDir, { recursive: true });

    const sqlite = new AnnaSqlite(join(tempRoot, "anna.sqlite"));
    const repos = createRepositories(sqlite);
    const hashEvents: Array<{ hash: string; forceReloadIdle?: boolean }> = [];
    const svc = new SkillsService(repos, {
      skillsDir,
      annaHome: join(fakeHome, ".anna"),
      userHomeOverride: fakeHome,
      onCatalogHashChanged: async (hash, opts) => {
        hashEvents.push({ hash, forceReloadIdle: opts?.forceReloadIdle });
        return { reloadedScopeKeys: ["anna:global"], markedRunningScopeKeys: ["sub_agent:busy-1"] };
      },
    });

    try {
      const { created } = await svc.createSkill({
        slug: "hot-skill",
        name: "hot-skill",
        description: "Initial trigger description",
        bodyMd: "# Body v1",
      });
      const hashAfterCreate = svc.getLastCatalogHash();
      const eventsBeforeBodyEdit = hashEvents.length;

      // Body-only edit MUST NOT change catalogHash (preserves warm ACP KV-cache!)
      await svc.updateSkill({ skillId: created.id, bodyMd: "# Body v2 updated instructions" });
      expect(svc.getLastCatalogHash()).toBe(hashAfterCreate);
      expect(hashEvents.length).toBe(eventsBeforeBodyEdit);

      // Index-level edit (description change) MUST change catalogHash & trigger lazy warm-pool refresh
      await svc.updateSkill({ skillId: created.id, description: "Updated trigger description" });
      expect(svc.getLastCatalogHash()).not.toBe(hashAfterCreate);
      expect(hashEvents.length).toBe(eventsBeforeBodyEdit + 1);

      // Manual one-click hot reload
      const reloadRes = await svc.reload({ forceRefresh: true });
      expect(reloadRes.reloadedScopeKeys).toEqual(["anna:global"]);
      expect(reloadRes.markedRunningScopeKeys).toEqual(["sub_agent:busy-1"]);

      // Lease-scoped fs.watch: active -> watchers attached; released -> activeWatcherCount === 0
      const leaseOn = svc.setWatchLease(true, 60_000);
      expect(leaseOn.watching).toBe(true);
      expect(svc.getActiveWatcherCount()).toBeGreaterThan(0);
      const leaseOff = svc.setWatchLease(false);
      expect(leaseOff.watching).toBe(false);
      expect(svc.getActiveWatcherCount()).toBe(0);
    } finally {
      svc.dispose();
      sqlite.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T84.6: Worktree targeted skill injection uses .git/info/exclude with 0 untracked git status pollution", async () => {
    const tempRoot = createTempDir("anna-t84-wt-");
    const repoDir = join(tempRoot, "repo");
    const wtDir = join(tempRoot, "repo", ".worktrees", "wt-skills-test");
    const skillsStore = join(tempRoot, "anna-skills");
    const skillDir = join(skillsStore, "targeted-guide");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: targeted-guide\ndescription: Project-specific guide\n---\nFollow guide.",
      "utf8",
    );

    try {
      const createdRepo = await createTestGitRepo(tempRoot, "repo");
      await execGit(createdRepo, ["worktree", "add", "-b", "wt/skills-test", wtDir]);

      const mounted = mountWorktreeManagedSkills(
        wtDir,
        [{ slug: "targeted-guide", canonicalDir: skillDir, cliTargets: ["antigravity", "codex", "opencode"] }],
        skillsStore,
      );
      expect(mounted.excludedSlugs).toEqual(["targeted-guide"]);
      expect(existsSync(join(wtDir, ".agents", "skills", "targeted-guide", "SKILL.md"))).toBe(true);
      expect(existsSync(join(wtDir, ".opencode", "skills", "targeted-guide", "SKILL.md"))).toBe(true);

      // Git status inside worktree MUST have 0 untracked pollution!
      const st = await execGit(wtDir, ["status", "--porcelain"]);
      expect(st.stdout.trim()).toBe("");

      // Unlinking removes junctions cleanly
      const removed = unlinkWorktreeManagedSkills(wtDir, skillsStore);
      expect(removed).toBeGreaterThanOrEqual(2);
      expect(existsSync(join(wtDir, ".agents", "skills", "targeted-guide"))).toBe(false);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T84.7: anna_manage_skills MCP tool is global-only, enforces DecisionGate on risky/external writes, and approves cleanly", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    const repoParent = createTempDir("anna-t84-mcp-proj-");
    const externalSrc = createTempDir("anna-t84-ext-src-");

    try {
      const repoDir = await createTestGitRepo(repoParent, "proj");
      const { project } = await client.call("project.create", {
        name: "Skills MCP Proj",
        rootPath: repoDir,
      });

      // Verify `anna` exposes `anna_manage_skills`, whereas `sub_agent` (anna_worker) NEVER does!
      const annaMcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const workerMcp = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: project.id,
        subAgentId: "sa_dummy",
      });
      const annaTools = await listMcpTools(env.httpUrl, annaMcp.token);
      const workerTools = await listMcpTools(env.httpUrl, workerMcp.token);
      expect(annaTools).toContain("anna_manage_skills");
      expect(workerTools).not.toContain("anna_manage_skills");

      // 1. Safe pure-Markdown create + groups + tags + list + reload pass directly
      const grpRes = await callMcpTool(env.httpUrl, annaMcp.token, "anna_manage_skills", {
        action: "group_create",
        groupName: "Automation",
      });
      expect(grpRes.isError).toBe(false);
      const groupId = (grpRes.data.group as { id: string }).id;

      const created = await callMcpTool(env.httpUrl, annaMcp.token, "anna_manage_skills", {
        action: "create",
        slug: "mcp-safe-skill",
        name: "mcp-safe-skill",
        description: "Pure markdown skill authored by ANNA",
        bodyMd: "# Safe Guide\nPure markdown only.",
        groupId,
        tags: ["automation", "safe"],
      });
      expect(created.isError).toBe(false);

      const listed = await callMcpTool(env.httpUrl, annaMcp.token, "anna_manage_skills", {
        action: "list",
        query: "mcp-safe",
        groupId,
        tag: "safe",
      });
      expect(listed.isError).toBe(false);
      expect((listed.data.skills as Array<{ slug: string }>).map((s) => s.slug)).toContain(
        "mcp-safe-skill",
      );

      // 2. External import with executable script MUST suspend behind DecisionGate (0 disk writes until approved!)
      const extSkillDir = join(externalSrc, "scripted-skill");
      mkdirSync(join(extSkillDir, "scripts"), { recursive: true });
      writeFileSync(
        join(extSkillDir, "SKILL.md"),
        "---\nname: scripted-skill\ndescription: Contains helper script\n---\nUse scripts/run.ps1",
        "utf8",
      );
      writeFileSync(join(extSkillDir, "scripts", "run.ps1"), "Write-Output 'ok'\n", "utf8");

      const importPromise = callMcpTool(env.httpUrl, annaMcp.token, "anna_manage_skills", {
        action: "import",
        sourceKind: "local_path",
        source: extSkillDir,
        projectId: project.id,
      });

      // Wait for pending DecisionCard to appear and verify zero disk write before approval
      let pendingDecisionId: string | null = null;
      for (let i = 0; i < 40; i++) {
        const pending = env.daemon.repos.decisions.listPending();
        const card = pending.find((c) => c.category === "skills_security");
        if (card) {
          pendingDecisionId = card.id;
          break;
        }
        await Bun.sleep(50);
      }
      expect(pendingDecisionId).not.toBeNull();
      expect(existsSync(join(env.daemon.skillsService.getSkillsDir(), "scripted-skill"))).toBe(
        false,
      );

      // Approve decision card -> import completes and writes to ~/.anna/skills/scripted-skill
      await client.call("decision.resolve", {
        decisionId: pendingDecisionId!,
        optionId: "approve",
        resolvedFromChannel: "anna",
      });
      const importRes = await importPromise;
      expect(importRes.isError).toBe(false);
      expect(existsSync(join(env.daemon.skillsService.getSkillsDir(), "scripted-skill", "SKILL.md"))).toBe(
        true,
      );
    } finally {
      client.close();
      await env.cleanup();
      rmSync(repoParent, { recursive: true, force: true });
      rmSync(externalSrc, { recursive: true, force: true });
    }
  });

  test("T84.8: Additive SQLite migration is idempotent and mobile system.hello strips skills & stays <= 200 KiB", () => {
    const dir = createTempDir("anna-t84-mig-");
    const db = new Database(join(dir, "upgrade.sqlite"));
    try {
      runMigrationsAndSeed(db);
      runMigrationsAndSeed(db);
      for (const tbl of ["skill_groups", "managed_skills", "external_skill_overrides"]) {
        const found = db
          .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(tbl);
        expect(found).not.toBeNull();
      }
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }

    const fakeSnapshot = {
      systemState: {
        schemaVersion: 10,
        annaCliDriver: "antigravity",
        annaStatus: "idle",
        defaultCliDriver: "antigravity",
        breakerActive: false,
        globalMemoryVersion: 1,
        preferredIde: "vscode",
        theme: "dark",
        updatedAt: Date.now(),
      },
      cliSupply: [],
      globalMemory: [],
      botGroups: [],
      projects: [],
      pendingDecisions: [],
      recentAnnaMessages: [],
      skills: Array.from({ length: 60 }, (_, i) => ({
        id: `anna-managed:skill-${i}`,
        name: `skill-${i}`,
        description: `Long description for skill ${i} `.repeat(20),
        source: "anna-managed" as const,
        path: `C:\\Users\\test\\.anna\\skills\\skill-${i}\\SKILL.md`,
      })),
    } as unknown as WorkspaceSnapshotDTO;
    const slim = slimWorkspaceSnapshotForMobile(fakeSnapshot);
    expect(slim.skills).toBeUndefined();
    expect(snapshotByteSize(slim)).toBeLessThanOrEqual(MOBILE_SNAPSHOT_TARGET_BYTES);
  });
});
