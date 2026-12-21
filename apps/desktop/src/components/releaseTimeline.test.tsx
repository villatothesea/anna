import { expect, open, test } from "nsh/test";
import type { Project, ReleaseRecord, TaskCardRecord } from "../client/types";
import { en, zh } from "../i18n";
import { RIGHT_PANE_VIEW_ORDER } from "./RightPane";
import {
  buildReleaseChangelogMarkdown,
  collectTimelineChannels,
  filterTimelineReleases,
  formatArtifactBytes,
  formatReleaseDate,
  formatReleaseTitle,
  formatVersionLabel,
  inferNextSemverVersion,
  isReleaseRelevantCard,
  isReleaseRelevantCommit,
  isReleaseRelevantRelease,
  isWebsiteOrNonReleaseFilesOnly,
  resolveArtifactFileName,
  resolveCardCommitEntries,
  resolveProjectVersionOverview,
} from "./ReleaseTimelinePane";

function makeCard(overrides: Partial<TaskCardRecord> = {}): TaskCardRecord {
  const now = Date.now();
  return {
    id: overrides.id ?? "tc_rt_1",
    projectId: overrides.projectId ?? "proj-alpha",
    seq: overrides.seq ?? 101,
    code: overrides.code ?? "C-101",
    subAgentId: overrides.subAgentId ?? null,
    workerCode: overrides.workerCode ?? "UI-POLISH",
    fromCardId: overrides.fromCardId ?? null,
    releaseId: overrides.releaseId ?? null,
    kind: overrides.kind ?? "code",
    title: overrides.title ?? "升级版本时间线推屏",
    goalSummary: overrides.goalSummary ?? "落地项目版本一览与二级时间线",
    items: overrides.items ?? [{ id: "chk_1", title: "完成推屏下钻", checked: true, updatedAt: now }],
    feedbackMd: overrides.feedbackMd ?? "已完成 **版本时间线** 推屏改造",
    livePhase: null,
    liveSummary: null,
    status: overrides.status ?? "merged_unreleased",
    baseCommit: "1111aaaa",
    headCommit: "2222bbbb",
    commits: overrides.commits ?? ["2222bbbb3333cccc"],
    ...(overrides.commitEntries ? { commitEntries: overrides.commitEntries } : {}),
    mergedCommit: overrides.mergedCommit ?? "2222bbbb3333cccc",
    diffAdd: overrides.diffAdd ?? 120,
    diffDel: overrides.diffDel ?? 18,
    changedFiles: overrides.changedFiles ?? ["apps/desktop/src/components/ReleaseTimelinePane.tsx"],
    verifyPassed: true,
    affectedChannels: overrides.affectedChannels ?? ["desktop", "mobile-ota"],
    releasedChannels: overrides.releasedChannels ?? [],
    ...(overrides.exemptedChannels ? { exemptedChannels: overrides.exemptedChannels } : {}),
    branch: "wt/ui-polish",
    isolationMode: "worktree",
    cliDriver: "antigravity",
    modelId: "gemini-4-neon",
    thinking: "high",
    allowedPaths: ["apps/desktop/src/**"],
    createdAt: overrides.createdAt ?? now - 60_000,
    updatedAt: overrides.updatedAt ?? now,
    mergedAt: overrides.mergedAt ?? now - 30_000,
    releasedAt: overrides.releasedAt ?? null,
    archivedAt: overrides.archivedAt ?? null,
  };
}

function makeRelease(overrides: Partial<ReleaseRecord> = {}): ReleaseRecord {
  const now = Date.now();
  return {
    id: overrides.id ?? "rel_rt_1",
    projectId: overrides.projectId ?? "proj-alpha",
    seq: overrides.seq ?? 1,
    code: overrides.code ?? "R-001",
    version: overrides.version !== undefined ? overrides.version : "0.14.1",
    status: overrides.status ?? "released",
    profileId: overrides.profileId ?? "desktop",
    profileName: overrides.profileName ?? "Desktop",
    channels: overrides.channels ?? ["desktop"],
    cardIds: overrides.cardIds ?? [],
    untrackedCommits: overrides.untrackedCommits ?? [],
    prevReleaseCommit: overrides.prevReleaseCommit ?? null,
    targetCommit: overrides.targetCommit ?? "abcdef1234567890",
    artifacts: overrides.artifacts ?? [],
    summaryMd: overrides.summaryMd ?? "本次发版包含 **桌面端渲染优化** 与稳定修复。",
    releaseAgentId: null,
    errorMessage: null,
    createdAt: overrides.createdAt ?? now - 120_000,
    updatedAt: overrides.updatedAt ?? now - 60_000,
    releasedAt: overrides.releasedAt ?? now - 60_000,
    archivedAt: overrides.archivedAt ?? null,
  };
}

test("C-192 · pure helpers cover version prediction, strict release/website filtering, commit resolution, changelog Markdown & zh/en parity", () => {
  // 1. RightPane slide order places release_timeline immediately after overview for horizontal push-in
  const viewIds = RIGHT_PANE_VIEW_ORDER.map((item) => item.id);
  expect(viewIds.indexOf("release_timeline")).toBe(viewIds.indexOf("overview") + 1);

  // 2. Version formatting & semver prediction
  expect(formatVersionLabel("0.14.1")).toBe("v0.14.1");
  expect(formatVersionLabel("v1.2.3")).toBe("v1.2.3");
  expect(inferNextSemverVersion("v0.14.1")).toBe("v0.14.2");
  expect(inferNextSemverVersion("1.2.9")).toBe("v1.2.10");
  expect(inferNextSemverVersion("v2.3")).toBe("v2.3.1");
  expect(inferNextSemverVersion("custom-tag")).toBeNull();
  expect(formatReleaseTitle({ code: "R-012", version: "0.14.2" })).toBe("v0.14.2 (R-012)");
  expect(formatReleaseTitle({ code: "R-013", version: null })).toBe("R-013");

  // 3. Artifact helpers
  expect(formatArtifactBytes(512)).toBe("512 B");
  expect(formatArtifactBytes(1536)).toBe("1.5 KB");
  expect(formatArtifactBytes(44_354_560)).toBe("42.3 MB");
  expect(resolveArtifactFileName("dist/portable-ready/ANNA-0.14.1-portable.zip")).toBe(
    "ANNA-0.14.1-portable.zip",
  );
  expect(resolveArtifactFileName("C:\\builds\\ANNA.exe")).toBe("ANNA.exe");

  // 4. Website / docs / exempted non-release filtering
  expect(isWebsiteOrNonReleaseFilesOnly(["apps/website/src/App.tsx", "docs/DECISIONS.md"])).toBe(true);
  expect(isWebsiteOrNonReleaseFilesOnly(["apps/desktop/src/components/RightPane.tsx"])).toBe(false);
  expect(isReleaseRelevantCommit({ subject: "feat(website): v6 showcase hero" })).toBe(false);
  expect(isReleaseRelevantCommit({ subject: "docs: update README" })).toBe(false);
  expect(isReleaseRelevantCommit({ subject: "feat(desktop): add release timeline" })).toBe(true);

  const webCard = makeCard({
    id: "tc_web",
    changedFiles: ["apps/website/src/pages/Home.tsx"],
  });
  const nonCodeCard = makeCard({ id: "tc_non_code", kind: "non_code" });
  const exemptArchivedCard = makeCard({
    id: "tc_exempt_arch",
    status: "archived",
    releaseId: null,
  });
  const codeCard = makeCard({
    id: "tc_real_code",
    changedFiles: ["apps/desktop/src/components/BriefingV2Board.tsx"],
    commitEntries: [
      { sha: "1122334455667788", subject: "feat(desktop): upgrade version overview" },
      { sha: "8877665544332211", subject: "fix(desktop): tighten watermark spacing" },
    ],
  });
  expect(isReleaseRelevantCard(webCard, [], { mode: "unreleased" })).toBe(false);
  expect(isReleaseRelevantCard(nonCodeCard, [], { mode: "unreleased" })).toBe(false);
  expect(isReleaseRelevantCard(exemptArchivedCard, [], { mode: "unreleased" })).toBe(false);
  expect(isReleaseRelevantCard(exemptArchivedCard, [], { mode: "released" })).toBe(false);
  expect(isReleaseRelevantCard(codeCard, [], { mode: "unreleased" })).toBe(true);

  const websiteRelease = makeRelease({
    id: "rel_web",
    profileId: "website",
    profileName: "Website",
    channels: ["website"],
  });
  const appRelease = makeRelease({
    id: "rel_app",
    code: "R-010",
    version: "0.14.1",
    profileId: "desktop",
    profileName: "Desktop",
    channels: ["desktop"],
    releasedAt: Date.UTC(2026, 11, 20, 10, 0, 0),
    artifacts: [
      {
        channel: "desktop",
        path: "dist/ANNA-0.14.1-portable.zip",
        sizeBytes: 44_354_560,
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        verified: true,
      },
    ],
    untrackedCommits: [
      { sha: "99aabbcc1122", subject: "chore(desktop): bump manifest version" },
      { sha: "ddeeff001122", subject: "feat(website): hide from changelog" },
    ],
  });
  expect(isReleaseRelevantRelease(websiteRelease)).toBe(false);
  expect(isReleaseRelevantRelease(appRelease)).toBe(true);

  // 5. Commit resolution & clean Markdown Changelog generation
  const commits = resolveCardCommitEntries(codeCard);
  expect(commits.map((c) => c.shortSha)).toEqual(["1122334", "8877665"]);

  const mdZh = buildReleaseChangelogMarkdown(appRelease, [codeCard], "zh");
  expect(mdZh).toContain(`## v0.14.1 (R-010) — ${formatReleaseDate(appRelease.releasedAt)}`);
  expect(mdZh).toContain("**通道：** Desktop");
  expect(mdZh).toContain("- **C-101** 升级版本时间线推屏");
  expect(mdZh).toContain("`1122334` feat(desktop): upgrade version overview");
  expect(mdZh).toContain("`99aabbc` chore(desktop): bump manifest version");
  expect(mdZh).not.toContain("hide from changelog");
  expect(mdZh).toContain("`ANNA-0.14.1-portable.zip` (42.3 MB) · SHA-256: `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`");

  const mdEn = buildReleaseChangelogMarkdown(appRelease, [codeCard], "en");
  expect(mdEn).toContain("**Channels:** Desktop");
  expect(mdEn).toContain("### Changes");
  expect(mdEn).toContain("### Artifacts");

  // 6. Project version overview strictly scoped to a single project
  const projMock = {
    id: "proj-alpha",
    name: "Alpha",
    releaseSync: {
      headCommit: "2222bbbb",
      hasManifest: true,
      sniffAvailable: false,
      channels: [
        {
          id: "desktop",
          name: "Desktop",
          mode: "script",
          kind: "local",
          source: "declared",
          version: "0.14.1",
          lastReleaseCode: "R-010",
          lastReleaseCommit: "abcdef12",
          lastReleasedAt: 1000,
          behindCards: 1,
          behindCommits: 2,
          untrackedAffectingCommits: 0,
          state: "behind",
        },
        {
          id: "mobile-ota",
          name: "Mobile OTA",
          mode: "script",
          kind: "public",
          source: "declared",
          version: "0.14.1",
          lastReleaseCode: "R-010",
          lastReleaseCommit: "2222bbbb",
          lastReleasedAt: 1000,
          behindCards: 0,
          behindCommits: 0,
          untrackedAffectingCommits: 0,
          state: "synced",
        },
      ],
    },
  } as unknown as Project;

  const overview = resolveProjectVersionOverview({
    project: projMock,
    releases: [appRelease, makeRelease({ id: "rel_other", projectId: "proj-beta", version: "9.9.9" })],
    pendingCards: [codeCard, webCard, makeCard({ id: "tc_beta", projectId: "proj-beta" })],
    locale: "zh",
  });
  expect(overview.currentVersion).toBe("v0.14.1");
  expect(overview.nextVersion).toBe("v0.14.2");
  expect(overview.behindCards).toBe(1);
  expect(overview.behindCommits).toBe(2);
  expect(overview.releasedCount).toBe(1);
  expect(overview.channelWatermarks.map((w) => w.id)).toEqual(["desktop", "mobile-ota"]);

  // Channel list & filter strictly isolate projectId
  expect(collectTimelineChannels(projMock, [appRelease, websiteRelease], "en").map((c) => c.id)).toEqual([
    "desktop",
    "mobile-ota",
  ]);
  expect(
    filterTimelineReleases(
      [appRelease, makeRelease({ id: "rel_beta", projectId: "proj-beta", version: "2.0.0" })],
      "proj-alpha",
      null,
      projMock,
    ).map((r) => r.id),
  ).toEqual(["rel_app"]);

  // 7. zh/en dictionary 100% key parity
  expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
});

test("C-192 · Level-1 version overview, horizontal push-screen Project Version Timeline, strict project & release filtering, Unreleased + R-xxx expand, Copy Changelog & back navigation", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 1100,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  const now = Date.now();
  const projA = "proj-alpha-v2";
  const projB = "proj-beta-other";

  // 1. Seed two separate dev+git projects with distinct versions & channels
  await app.host.send("anna.event", {
    seqId: 10101,
    type: "project.created",
    payload: {
      project: {
        id: projA,
        name: "AlphaApp",
        path: "E:\\Work\\AlphaApp",
        kind: "dev",
        isGitRepo: true,
        releaseProfiles: [
          { id: "desktop", name: "Desktop", mode: "script", kind: "local", settlesCards: true, version: "0.14.1" },
          { id: "mobile-ota", name: "Mobile OTA", mode: "script", kind: "public", settlesCards: true, version: "0.14.0" },
        ],
        releaseSync: {
          headCommit: "aaaa1111bbbb2222",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            {
              id: "desktop",
              name: "Desktop",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "0.14.1",
              lastReleaseCode: "R-010",
              lastReleaseCommit: "aaaa1111bbbb2222",
              lastReleasedAt: now - 3600_000,
              behindCards: 0,
              behindCommits: 0,
              untrackedAffectingCommits: 0,
              state: "synced",
            },
            {
              id: "mobile-ota",
              name: "Mobile OTA",
              mode: "script",
              kind: "public",
              source: "declared",
              version: "0.14.0",
              lastReleaseCode: "R-009",
              lastReleaseCommit: "9999888877776666",
              lastReleasedAt: now - 7200_000,
              behindCards: 1,
              behindCommits: 2,
              untrackedAffectingCommits: 0,
              state: "behind",
            },
          ],
        },
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 10102,
    type: "project.created",
    payload: {
      project: {
        id: projB,
        name: "BetaService",
        path: "E:\\Work\\BetaService",
        kind: "dev",
        isGitRepo: true,
        releaseSync: {
          headCommit: "bbbb2222",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            {
              id: "public",
              name: "Public",
              mode: "script",
              kind: "public",
              source: "declared",
              version: "2.1.0",
              lastReleaseCode: "R-001",
              lastReleaseCommit: "bbbb2222",
              lastReleasedAt: now - 1000,
              behindCards: 0,
              behindCommits: 0,
              untrackedAffectingCommits: 0,
              state: "synced",
            },
          ],
        },
      },
    },
  });

  // 2. Push AlphaApp cards: 1 genuine unreleased code card, 1 website-only card (must be filtered),
  //    1 routine archived card without releaseId (must be filtered), 1 released card, plus 1 BetaService card (must never leak into AlphaApp timeline)
  await app.host.send("anna.event", {
    seqId: 10103,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_alpha_unrel_1",
        projectId: projA,
        seq: 192,
        code: "C-192",
        title: "移动端热更差分同步引擎",
        status: "merged_unreleased",
        affectedChannels: ["mobile-ota"],
        releasedChannels: ["desktop"],
        changedFiles: ["apps/mobile-demo/src/sync.ts"],
        mergedCommit: "aa11bb22cc33dd44",
        commitEntries: [
          { sha: "aa11bb22cc33dd44", subject: "feat(mobile): differential OTA sync engine" },
          { sha: "ee55ff6600112233", subject: "fix(mobile): handle resume after reconnect" },
        ],
        feedbackMd: "已完成 **差分同步引擎** 并通过无头单测。",
      }),
    },
  });

  await app.host.send("anna.event", {
    seqId: 10104,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_alpha_website_ignore",
        projectId: projA,
        seq: 190,
        code: "C-190",
        title: "官网首页六幕演示改版",
        status: "merged_unreleased",
        affectedChannels: ["mobile-ota"],
        changedFiles: ["apps/website/src/App.tsx", "apps/website/src/styles.css"],
        mergedCommit: "77889900aabbccdd",
        commitEntries: [{ sha: "77889900aabbccdd", subject: "feat(website): v6 landing page" }],
      }),
    },
  });

  await app.host.send("anna.event", {
    seqId: 10105,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_alpha_exempt_ignore",
        projectId: projA,
        seq: 185,
        code: "C-185",
        title: "调研文档免发归档",
        kind: "non_code",
        status: "archived",
        releaseId: null,
        changedFiles: ["docs/RESEARCH.md"],
      }),
    },
  });

  await app.host.send("anna.event", {
    seqId: 10106,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_alpha_rel_card",
        projectId: projA,
        seq: 180,
        code: "C-180",
        title: "聊天流底部精准锁定",
        status: "released",
        releaseId: "rel_alpha_10",
        changedFiles: ["apps/desktop/src/components/ChatView.tsx"],
        mergedCommit: "1234abcd5678ef90",
        commitEntries: [{ sha: "1234abcd5678ef90", subject: "fix(desktop): pin long ChatView to bottom" }],
      }),
    },
  });

  await app.host.send("anna.event", {
    seqId: 10107,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_beta_leak_guard",
        projectId: projB,
        seq: 5,
        code: "C-005",
        title: "Beta 专属私有改动",
        status: "merged_unreleased",
        changedFiles: ["services/beta/index.ts"],
      }),
    },
  });

  // 3. Push two AlphaApp historical releases (one with version, one without version -> fallback R-xxx) + one BetaService release
  await app.host.send("anna.event", {
    seqId: 10108,
    type: "release.updated",
    payload: {
      release: makeRelease({
        id: "rel_alpha_10",
        projectId: projA,
        seq: 10,
        code: "R-010",
        version: "0.14.1",
        profileId: "desktop",
        profileName: "Desktop",
        channels: ["desktop"],
        cardIds: ["tc_alpha_rel_card"],
        targetCommit: "1234abcd5678ef90",
        summaryMd: "桌面端 **稳定版本**，修复长对话滚动定位。",
        artifacts: [
          {
            channel: "desktop",
            path: "dist/portable-ready/AlphaApp-0.14.1-win.zip",
            sizeBytes: 38_797_312,
            sha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
            verified: true,
          },
        ],
        releasedAt: now - 3600_000,
        archivedAt: now - 3500_000,
      }),
    },
  });

  await app.host.send("anna.event", {
    seqId: 10109,
    type: "release.updated",
    payload: {
      release: makeRelease({
        id: "rel_alpha_9",
        projectId: projA,
        seq: 9,
        code: "R-009",
        version: null,
        profileId: "mobile-ota",
        profileName: "Mobile OTA",
        channels: ["mobile-ota"],
        cardIds: [],
        targetCommit: "9999888877776666",
        summaryMd: "手机端热更基础包",
        releasedAt: now - 7200_000,
        archivedAt: now - 7100_000,
      }),
    },
  });

  await app.host.send("anna.event", {
    seqId: 10110,
    type: "release.updated",
    payload: {
      release: makeRelease({
        id: "rel_beta_1",
        projectId: projB,
        seq: 1,
        code: "R-001",
        version: "2.1.0",
        profileId: "public",
        profileName: "Public",
        channels: ["public"],
        summaryMd: "BetaService 公开版本",
        releasedAt: now - 1000,
        archivedAt: now - 500,
      }),
    },
  });

  // === Verify Level-1 Overview in Briefing V2 (C-210: strictly 1-line row without outer version/channel pill pileup) ===
  expect(app.layout("id:briefing-v2-version-history-toggle")).toBeNull();
  expect(app.layout("id:briefing-v2-plan-queue-section")).toBeNull();
  expect(app.layout(`id:briefing-v2-proj-current-ver-${projA}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-proj-next-ver-${projA}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-ch-watermark-${projA}-desktop`)).toBeNull();
  expect(app.layout(`id:briefing-v2-ch-watermark-${projA}-mobile-ota`)).toBeNull();
  expect(app.layout(`id:briefing-v2-version-timeline-btn-${projA}`)).not.toBeNull();
  expect(app.layout(`id:briefing-v2-confirm-release-${projA}`)).not.toBeNull();

  const level1Texts = app.texts().join("\n");
  expect(level1Texts).toContain("1/2 端待发 · 2 项");

  // === Click 「时间线 ›」 -> Horizontal Push-Screen into Full-Page Project Version Timeline ===
  await app.press(`id:briefing-v2-version-timeline-btn-${projA}`);
  await app.waitUntil(() => app.layout("id:release-timeline-pane") !== null);

  // Full-page right-pane takeover with back button & project title
  expect(app.layout("id:right-back-overview-btn")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("AlphaApp · 版本时间线");
  expect(app.layout("id:release-timeline-current-version")).not.toBeNull();
  expect(app.layout("id:release-timeline-next-version")).not.toBeNull();

  // === Verify Unreleased Section (Strict Project Isolation + Website/Exempt Filtering) ===
  expect(app.layout("id:release-timeline-unreleased-card-tc_alpha_unrel_1")).not.toBeNull();
  expect(app.layout("id:release-timeline-card-commit-tc_alpha_unrel_1-aa11bb2")).not.toBeNull();
  expect(app.layout("id:release-timeline-card-commit-tc_alpha_unrel_1-ee55ff6")).not.toBeNull();
  // Website-only card, non-code archived card, and BetaService card/release MUST NOT appear
  expect(app.layout("id:release-timeline-unreleased-card-tc_alpha_website_ignore")).toBeNull();
  expect(app.layout("id:release-timeline-unreleased-card-tc_alpha_exempt_ignore")).toBeNull();
  expect(app.layout("id:release-timeline-unreleased-card-tc_beta_leak_guard")).toBeNull();
  expect(app.layout("id:release-timeline-release-rel_beta_1")).toBeNull();

  // Expand unreleased card details (Markdown rendered without raw ** stars)
  await app.press("id:release-timeline-card-toggle-tc_alpha_unrel_1");
  await app.waitUntil(() => app.layout("id:release-timeline-card-detail-tc_alpha_unrel_1") !== null);
  const unreleasedDetailTexts = app.texts().join("\n");
  expect(unreleasedDetailTexts).toContain("差分同步引擎");
  expect(unreleasedDetailTexts).not.toContain("**差分同步引擎**");

  // === Verify Historical Releases (`v0.14.1 (R-010)` + fallback `R-009` + Expand + Artifacts + Commits) ===
  expect(app.layout("id:release-timeline-release-rel_alpha_10")).not.toBeNull();
  expect(app.layout("id:release-timeline-release-rel_alpha_9")).not.toBeNull();
  expect(app.layout("id:release-timeline-release-body-rel_alpha_10")).toBeNull(); // LazyCollapsible default closed

  const timelineHeaderTexts = app.texts().join("\n");
  expect(timelineHeaderTexts).toContain("v0.14.1 (R-010)");
  expect(timelineHeaderTexts).toContain("R-009");
  expect(timelineHeaderTexts).not.toContain("BetaService 公开版本");

  // Expand R-010 -> reveals Markdown summary, platform artifact + SHA-256 copy, C-180 + commit history
  await app.press("id:release-timeline-release-toggle-rel_alpha_10");
  await app.waitUntil(() => app.layout("id:release-timeline-release-body-rel_alpha_10") !== null);
  expect(app.layout("id:release-timeline-release-artifacts-rel_alpha_10")).not.toBeNull();
  expect(app.layout("id:release-timeline-artifact-sha-rel_alpha_10-0")).not.toBeNull();
  expect(app.layout("id:release-timeline-release-card-rel_alpha_10-tc_alpha_rel_card")).not.toBeNull();
  expect(app.layout("id:release-timeline-release-commit-rel_alpha_10-1234abc")).not.toBeNull();

  const expandedRelTexts = app.texts().join("\n");
  expect(expandedRelTexts).toContain("AlphaApp-0.14.1-win.zip");
  expect(expandedRelTexts).toContain("37.0 MB");
  expect(expandedRelTexts).toContain("a1b2c3d4e5f6");
  expect(expandedRelTexts).toContain("fix(desktop): pin long ChatView to bottom");
  expect(expandedRelTexts).not.toContain("**稳定版本**");

  // Click artifact SHA-256 copy button -> shows copied state
  await app.press("id:release-timeline-artifact-sha-rel_alpha_10-0");
  expect(app.texts().join("\n")).toContain("已复制 SHA");

  // Click one-click 「复制更新日志」 button -> shows copied state
  await app.press("id:release-timeline-copy-changelog-rel_alpha_10");
  await app.waitUntil(() => app.layout("id:release-timeline-copy-changelog-done-rel_alpha_10") !== null);

  // Channel filtering narrows both Unreleased and Historical Releases
  await app.press("id:release-timeline-ch-desktop");
  expect(app.layout("id:release-timeline-release-rel_alpha_10")).not.toBeNull();
  expect(app.layout("id:release-timeline-release-rel_alpha_9")).toBeNull();
  expect(app.layout("id:release-timeline-unreleased-card-tc_alpha_unrel_1")).toBeNull();

  await app.press("id:release-timeline-ch-all");
  expect(app.layout("id:release-timeline-release-rel_alpha_9")).not.toBeNull();
  expect(app.layout("id:release-timeline-unreleased-card-tc_alpha_unrel_1")).not.toBeNull();

  // Click top `←` back button -> smoothly slides back to Briefing V2 overview
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-board") !== null);
  expect(app.layout(`id:briefing-v2-version-timeline-btn-${projA}`)).not.toBeNull();

  // Click 「时间线 ›」 again and filter to `mobile-ota` inside timeline, then drill into Diff
  await app.press(`id:briefing-v2-version-timeline-btn-${projA}`);
  await app.waitUntil(() => app.layout("id:release-timeline-pane") !== null);
  await app.press("id:release-timeline-ch-mobile-ota");
  expect(app.accessibility("id:release-timeline-ch-mobile-ota")?.selected).toBe(true);
  expect(app.layout("id:release-timeline-release-rel_alpha_9")).not.toBeNull();
  expect(app.layout("id:release-timeline-release-rel_alpha_10")).toBeNull();
  expect(app.layout("id:release-timeline-unreleased-card-tc_alpha_unrel_1")).not.toBeNull();

  // Click 「看 Diff」 on unreleased C-192 -> opens right-pane diff view with 「← 返回时间线」 back button
  await app.press("id:release-timeline-card-diff-tc_alpha_unrel_1");
  await app.waitUntil(() => app.layout("id:right-pane-slot-diff") !== null);
  expect(app.layout("id:right-back-label")).not.toBeNull();
  expect(app.texts()).toContain("返回时间线");

  // First back press returns to the project's Release Timeline (preserving `mobile-ota` channel filter!)
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:release-timeline-pane") !== null);
  expect(app.accessibility("id:release-timeline-ch-mobile-ota")?.selected).toBe(true);

  // Second back press returns from Timeline to Briefing V2
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-board") !== null);
});
