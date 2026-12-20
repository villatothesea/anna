import { expect, open, test } from "nsh/test";
import type { SkillCatalogSnapshotDTO } from "../client/types";

function makeDemoSkillsCatalog(): SkillCatalogSnapshotDTO {
  return {
    revision: 2,
    catalogHash: "demo-skills-hash-2",
    annaSkillsDir: "C:\\Users\\demo\\.anna\\skills",
    groups: [
      { id: "sgrp_fe", name: "Frontend", color: "#88c0d0", sortOrder: 0, createdAt: 1, updatedAt: 1 },
      { id: "sgrp_ops", name: "Ops", color: "#a3be8c", sortOrder: 1, createdAt: 1, updatedAt: 1 },
    ],
    allTags: ["svg", "web"],
    summary: {
      total: 2,
      enabled: 2,
      managed: 1,
      updatesAvailable: 1,
      issuesCount: 0,
      reclaimableDuplicateBytes: 0,
    },
    scannedAt: 1797150000000,
    entries: [
      {
        id: "mskill_agent_reach",
        slug: "agent-reach",
        name: "agent-reach",
        description: "Cross-platform read-only content reader across web sources.",
        managed: true,
        readOnly: false,
        enabled: true,
        source: "anna-managed",
        originKind: "github_repo",
        canonicalPath: "C:\\Users\\demo\\.anna\\skills\\agent-reach",
        skillMdPath: "C:\\Users\\demo\\.anna\\skills\\agent-reach\\SKILL.md",
        skillMdSha256: "aaaa1111bbbb2222",
        scope: "global",
        bindings: { groupIds: [], projectIds: [], subAgentIds: [] },
        groupId: "sgrp_ops",
        tags: ["web"],
        cliTargets: ["antigravity", "codex", "opencode"],
        cliSyncStates: [
          { cli: "antigravity", targeted: true, active: true, linkMode: "junction", targetPath: null },
          { cli: "codex", targeted: true, active: true, linkMode: "junction", targetPath: null },
          { cli: "opencode", targeted: true, active: true, linkMode: "junction", targetPath: null },
        ],
        hasScripts: false,
        hasOpenAiYaml: false,
        allowImplicitInvocation: true,
        updateAvailable: true,
        duplicateLocations: [],
        healthIssues: [],
        sizeBytes: 2400,
        updatedAt: 1797150000000,
      },
      {
        id: "disc:global-agents:anatomy",
        slug: "anatomy",
        name: "anatomy",
        description: "Build crafted interactive isometric SVG explanatory figures.",
        managed: false,
        readOnly: false,
        enabled: true,
        source: "global-agents",
        originKind: "external_discovered",
        canonicalPath: "C:\\Users\\demo\\.agents\\skills\\anatomy",
        skillMdPath: "C:\\Users\\demo\\.agents\\skills\\anatomy\\SKILL.md",
        skillMdSha256: "cccc3333dddd4444",
        scope: "global",
        bindings: { groupIds: [], projectIds: [], subAgentIds: [] },
        groupId: "sgrp_fe",
        tags: ["svg"],
        cliTargets: ["antigravity", "codex", "opencode"],
        cliSyncStates: [
          { cli: "antigravity", targeted: true, active: true, linkMode: "physical", targetPath: null },
          { cli: "codex", targeted: true, active: true, linkMode: "physical", targetPath: null },
          { cli: "opencode", targeted: true, active: true, linkMode: "physical", targetPath: null },
        ],
        hasScripts: true,
        hasOpenAiYaml: false,
        allowImplicitInvocation: true,
        updateAvailable: false,
        duplicateLocations: [],
        healthIssues: [],
        sizeBytes: 30900,
        updatedAt: 1797150000000,
      },
    ],
  };
}

test("Settings omits the top-level Skills tab while preserving live skills.catalogUpdated ingestion for composer & plugins", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    reducedMotion: true,
  });

  await app.press("id:topbar-settings-btn");

  // Top-level Settings bar contains the 8 remaining tabs and NO Skills tab
  for (const id of [
    "providers",
    "orchestration",
    "guardrails",
    "mcp",
    "remote",
    "fastsh",
    "plugins",
    "about",
  ]) {
    expect(app.layout(`id:settings-tab-${id}`)).not.toBeNull();
  }
  expect(app.layout("id:settings-tab-skills")).toBeNull();
  expect(app.layout("id:settings-skills-tab")).toBeNull();

  // Backend skills.catalogUpdated events remain fully functional (feeds composer `/` skills popover)
  await app.host.send("anna.event", {
    type: "skills.catalogUpdated",
    payload: makeDemoSkillsCatalog(),
  });

  await app.type("id:chat-composer-input", "/agent");
  expect(app.shows("id:composer-skills-popover")).toBe(true);
  expect(app.texts().join("\n")).toContain("agent-reach");
});
