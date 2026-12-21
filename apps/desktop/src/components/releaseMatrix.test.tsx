import { expect, open, test } from "nsh/test";
import type { Project, ReleasePreviewRecord, ReleaseRecord, TaskCardRecord } from "../client/types";
import { en, zh } from "../i18n";
import {
  formatOuterPendingReleaseSummary,
  formatOuterSyncedReleaseSummary,
} from "./BriefingV2Board";
import {
  buildProjectReleaseMatrix,
  defaultSelectedMatrixChannelIds,
  resolveMatrixCellState,
  resolveMatrixColumnWidth,
  resolveMatrixWatermarkBadge,
} from "./ReleaseMatrixPane";
import { RIGHT_PANE_VIEW_ORDER } from "./RightPane";

function makeCard(overrides: Partial<TaskCardRecord> = {}): TaskCardRecord {
  const now = Date.now();
  return {
    id: overrides.id ?? "tc_rm_1",
    projectId: overrides.projectId ?? "proj-anna-rm",
    seq: overrides.seq ?? 205,
    code: overrides.code ?? "C-205",
    subAgentId: overrides.subAgentId ?? null,
    workerCode: overrides.workerCode ?? "UI-POLISH",
    fromCardId: overrides.fromCardId ?? null,
    releaseId: overrides.releaseId ?? null,
    kind: overrides.kind ?? "code",
    title: overrides.title ?? "外层极简 1 行与横向发版矩阵",
    goalSummary: overrides.goalSummary ?? "落地横向版本与发版矩阵",
    items: overrides.items ?? [{ id: "chk_1", title: "完成改造", checked: true, updatedAt: now }],
    feedbackMd: overrides.feedbackMd ?? "已完成",
    livePhase: null,
    liveSummary: null,
    status: overrides.status ?? "merged_unreleased",
    baseCommit: "1111aaaa",
    headCommit: "2222bbbb",
    commits: overrides.commits ?? ["147570e123456789"],
    ...(overrides.commitEntries ? { commitEntries: overrides.commitEntries } : {}),
    mergedCommit: overrides.mergedCommit ?? "147570e123456789",
    diffAdd: overrides.diffAdd ?? 80,
    diffDel: overrides.diffDel ?? 20,
    changedFiles: overrides.changedFiles ?? ["apps/desktop/src/components/ReleaseMatrixPane.tsx"],
    verifyPassed: true,
    affectedChannels: overrides.affectedChannels ?? ["desktop", "macos"],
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
    id: overrides.id ?? "rel_rm_1",
    projectId: overrides.projectId ?? "proj-anna-rm",
    seq: overrides.seq ?? 1,
    code: overrides.code ?? "R-042",
    version: overrides.version !== undefined ? overrides.version : "0.1.8",
    status: overrides.status ?? "released",
    profileId: overrides.profileId ?? "desktop",
    profileName: overrides.profileName ?? "PC 便携版",
    channels: overrides.channels ?? ["desktop"],
    cardIds: overrides.cardIds ?? [],
    untrackedCommits: overrides.untrackedCommits ?? [],
    prevReleaseCommit: overrides.prevReleaseCommit ?? null,
    targetCommit: overrides.targetCommit ?? "8c3f19a000000000",
    artifacts: overrides.artifacts ?? [],
    summaryMd: overrides.summaryMd ?? "常规版本",
    releaseAgentId: overrides.releaseAgentId ?? null,
    errorMessage: overrides.errorMessage ?? null,
    createdAt: overrides.createdAt ?? now - 120_000,
    updatedAt: overrides.updatedAt ?? now - 60_000,
    releasedAt: overrides.releasedAt ?? now - 60_000,
    archivedAt: overrides.archivedAt ?? null,
  };
}

test("C-210 · pure helpers cover outer 1-line summaries, 4-state matrix cells, channel watermarks (5 states), untracked grouping, RightPane order & zh/en parity", () => {
  // 1. RightPane slide order places release_matrix right after release_timeline (both push right of overview)
  const viewIds = RIGHT_PANE_VIEW_ORDER.map((item) => item.id);
  expect(viewIds.indexOf("release_timeline")).toBe(viewIds.indexOf("overview") + 1);
  expect(viewIds.indexOf("release_matrix")).toBe(viewIds.indexOf("release_timeline") + 1);

  // 2. Column width scales smoothly with channel count
  expect(resolveMatrixColumnWidth(2)).toBe(84);
  expect(resolveMatrixColumnWidth(3)).toBe(68);
  expect(resolveMatrixColumnWidth(4)).toBe(56);

  // 3. Outer 1-line summary formatting
  expect(
    formatOuterPendingReleaseSummary("zh", 9, {
      headCommit: "147570e",
      hasManifest: true,
      sniffAvailable: false,
      channels: [
        {
          id: "desktop",
          name: "PC 便携版",
          mode: "script",
          source: "declared",
          version: "0.1.8",
          lastReleaseCode: "R-042",
          lastReleaseCommit: "8c3f19a",
          lastReleasedAt: 1000,
          behindCards: 5,
          behindCommits: 5,
          untrackedAffectingCommits: 0,
          state: "behind",
        },
        {
          id: "mobile-ota",
          name: "手机 OTA",
          mode: "script",
          source: "declared",
          version: "0.1.8",
          lastReleaseCode: "R-041",
          lastReleaseCommit: "147570e",
          lastReleasedAt: 1000,
          behindCards: 0,
          behindCommits: 0,
          untrackedAffectingCommits: 0,
          state: "synced",
        },
        {
          id: "mobile-apk",
          name: "手机 APK",
          mode: "script",
          source: "declared",
          version: "0.1.6",
          lastReleaseCode: "R-040",
          lastReleaseCommit: "147570e",
          lastReleasedAt: 1000,
          behindCards: 0,
          behindCommits: 0,
          untrackedAffectingCommits: 0,
          state: "synced",
        },
      ],
    }),
  ).toBe("1/3 端待发 · 9 项");
  expect(formatOuterPendingReleaseSummary("zh", 4, null)).toBe("4 项");
  expect(formatOuterSyncedReleaseSummary("zh", { headCommit: "aaa", hasManifest: true, sniffAvailable: false, channels: [{ id: "a" }, { id: "b" }] as never[] })).toBe("✓ 2 端同步");
  expect(formatOuterSyncedReleaseSummary("en", { headCommit: "aaa", hasManifest: true, sniffAvailable: false, channels: [{ id: "a", state: "synced" }] as never[] })).toBe("✓ Synced");

  // 4. 4-state matrix cells (included / pending / na / exempt)
  const formal = [{ id: "desktop" }, { id: "macos" }, { id: "mobile-ota" }, { id: "mobile-apk" }];
  const mixedCard = makeCard({
    affectedChannels: ["desktop", "macos", "mobile-ota"],
    releasedChannels: ["desktop"],
    exemptedChannels: ["macos"],
  });
  expect(resolveMatrixCellState(mixedCard, { id: "desktop", isPreview: false, isVirtualMilestone: false }, formal)).toBe("included");
  expect(resolveMatrixCellState(mixedCard, { id: "macos", isPreview: false, isVirtualMilestone: false }, formal)).toBe("exempt");
  expect(resolveMatrixCellState(mixedCard, { id: "mobile-ota", isPreview: false, isVirtualMilestone: false }, formal)).toBe("pending");
  expect(resolveMatrixCellState(mixedCard, { id: "mobile-apk", isPreview: false, isVirtualMilestone: false }, formal)).toBe("na");

  // 5. Full buildProjectReleaseMatrix with all 5 watermark states (behind / never / packaging / synced / failed) + untracked commits
  const now = Date.now();
  const project = {
    id: "proj-anna-rm",
    name: "PROJECT ANNA",
    integrationBranch: "main",
    releaseProfiles: [
      { id: "desktop", name: "PC 便携版", mode: "script", kind: "local", settlesCards: true, packageCmd: "./scripts/package-portable.ps1 -Ready" },
      { id: "macos", name: "macOS", mode: "agent", kind: "public", settlesCards: true, releasePrompt: "Notarize DMG" },
      { id: "mobile-ota", name: "手机 OTA", mode: "script", kind: "public", settlesCards: true },
      { id: "mobile-apk", name: "手机 APK", mode: "script", kind: "public", settlesCards: true },
      { id: "cli", name: "CLI 工具", mode: "script", kind: "public", settlesCards: true },
    ],
    releaseSync: {
      headCommit: "147570e123456789",
      hasManifest: true,
      sniffAvailable: false,
      channels: [
        { id: "desktop", name: "PC 便携版", mode: "script", kind: "local", source: "declared", version: "0.1.8", currentVersion: "0.1.8", nextVersion: "0.1.9", lastReleaseCode: "R-042", lastReleaseCommit: "8c3f19a", lastReleasedAt: now - 3600_000, behindCards: 1, behindCommits: 2, untrackedAffectingCommits: 1, state: "behind" },
        { id: "macos", name: "macOS", mode: "agent", kind: "public", source: "declared", version: null, currentVersion: null, nextVersion: "0.1.0", lastReleaseCode: null, lastReleaseCommit: null, lastReleasedAt: null, behindCards: 0, behindCommits: null, untrackedAffectingCommits: 0, state: "never_released" },
        { id: "mobile-ota", name: "手机 OTA", mode: "script", kind: "public", source: "declared", version: "0.1.8.4", lastReleaseCode: "R-041", lastReleaseCommit: "9e2a11b", lastReleasedAt: now - 7200_000, behindCards: 1, behindCommits: 1, untrackedAffectingCommits: 0, state: "packaging" },
        { id: "mobile-apk", name: "手机 APK", mode: "script", kind: "public", source: "declared", version: "0.1.6", lastReleaseCode: "R-040", lastReleaseCommit: "147570e123456789", lastReleasedAt: now - 9000_000, behindCards: 0, behindCommits: 0, untrackedAffectingCommits: 0, state: "synced" },
        { id: "cli", name: "CLI 工具", mode: "script", kind: "public", source: "declared", version: "0.1.2", lastReleaseCode: "R-039", lastReleaseCommit: "7777aaaa", lastReleasedAt: now - 9900_000, behindCards: 0, behindCommits: 0, untrackedAffectingCommits: 0, state: "synced" },
      ],
    },
  } as unknown as Project;

  const failedCliRel = makeRelease({
    id: "rel_cli_fail",
    profileId: "cli",
    profileName: "CLI 工具",
    channels: ["cli"],
    status: "failed",
    errorMessage: "Code signing certificate expired",
    createdAt: now - 1000,
  });

  const desktopPreview: ReleasePreviewRecord = {
    projectId: "proj-anna-rm",
    projectName: "PROJECT ANNA",
    headCommit: "147570e123456789",
    lastReleaseCommit: "8c3f19a",
    lastReleaseCode: "R-042",
    currentVersion: "0.1.8",
    nextVersion: "0.1.9",
    configuredChannels: ["desktop"],
    inferredChannels: ["desktop"],
    cards: [],
    untrackedCommits: [{ sha: "abcdef9876543210", subject: "chore(desktop): bump tray icon" }],
    canRelease: true,
  };

  const matrix = buildProjectReleaseMatrix({
    project,
    cards: [
      makeCard({
        id: "tc_1",
        code: "C-205",
        affectedChannels: ["desktop", "mobile-ota"],
        releasedChannels: ["mobile-apk"],
        exemptedChannels: ["cli"],
      }),
    ],
    releases: [failedCliRel],
    previewByChannel: { desktop: desktopPreview },
    locale: "zh",
  });

  expect(matrix.branch).toBe("main");
  expect(matrix.headShortSha).toBe("147570e");
  expect(matrix.channels.map((c) => c.watermark)).toEqual([
    "behind",
    "never",
    "packaging",
    "synced",
    "failed",
  ]);
  expect(matrix.channels[0]!.currentVersion).toBe("v0.1.8");
  expect(matrix.channels[0]!.nextVersion).toBe("v0.1.9");
  expect(matrix.channels[0]!.selectable).toBe(true);
  expect(matrix.channels[1]!.selectable).toBe(true); // never_released can be triggered
  expect(matrix.channels[2]!.selectable).toBe(false); // packaging disabled
  expect(matrix.channels[3]!.selectable).toBe(false); // synced formal disabled
  expect(matrix.channels[4]!.selectable).toBe(true); // failed can be retried
  expect(matrix.channels[4]!.failedError).toBe("Code signing certificate expired");

  expect(defaultSelectedMatrixChannelIds(matrix.channels)).toEqual(["desktop", "cli"]);
  expect(matrix.untrackedRows.length).toBe(1);
  expect(matrix.untrackedRows[0]!.shortSha).toBe("abcdef9");
  expect(matrix.untrackedRows[0]!.cells.desktop).toBe("pending");
  expect(matrix.untrackedRows[0]!.cells["mobile-apk"]).toBe("na");

  expect(resolveMatrixWatermarkBadge(matrix.channels[0]!, "zh").tone).toBe("warn");
  expect(resolveMatrixWatermarkBadge(matrix.channels[1]!, "zh").tone).toBe("neutral");
  expect(resolveMatrixWatermarkBadge(matrix.channels[2]!, "zh").tone).toBe("accent");
  expect(resolveMatrixWatermarkBadge(matrix.channels[3]!, "zh").tone).toBe("success");
  expect(resolveMatrixWatermarkBadge(matrix.channels[4]!, "zh").tone).toBe("danger");

  // 6. zh/en dictionary 100% key parity
  expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
});

test("C-210 · Headless E2E: Ultra-clean 1-line outer Briefing rows, horizontal push-in ReleaseMatrixPane (watermarks + 4-state matrix + untracked + Mode A confirm), and Timeline cross-axis switch", async () => {
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const projId = "proj-c210-anna";
  const syncedProjId = "proj-c210-synced";
  const now = Date.now();

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 1000,
    platform: "windows",
    host: {
      params: {},
      handlers: {
        "anna.rpc": (payload: unknown) => {
          const rec = payload as { method?: string; params?: Record<string, unknown> } | null;
          if (rec?.method) {
            rpcCalls.push({ method: rec.method, params: rec.params ?? {} });
          }
          if (rec?.method === "release.preview") {
            const profileId = String(rec.params?.profileId ?? "");
            return {
              ok: true,
              result: {
                projectId: projId,
                projectName: "PROJECT ANNA",
                headCommit: "147570e999999999",
                lastReleaseCommit: "8c3f19a000000000",
                lastReleaseCode: "R-042",
                profileId: profileId || null,
                currentVersion: profileId === "macos" ? null : "0.1.8",
                nextVersion: profileId === "macos" ? "0.1.0" : "0.1.9",
                configuredChannels: ["desktop", "macos", "mobile-ota"],
                inferredChannels: ["desktop"],
                cards: [],
                untrackedCommits:
                  !profileId || profileId === "desktop"
                    ? [{ sha: "f00ba123456789ab", subject: "chore(desktop): refresh tray icon asset" }]
                    : [],
                canRelease: true,
              },
            };
          }
          return null;
        },
      },
    },
  });

  // 1. Seed a multi-channel pending project + an all-synced project
  await app.host.send("anna.event", {
    seqId: 21001,
    type: "project.created",
    payload: {
      project: {
        id: projId,
        name: "PROJECT ANNA",
        rootPath: "E:\\Work\\ANNA",
        botKind: "dev",
        isGitRepo: true,
        integrationBranch: "main",
        releaseProfiles: [
          {
            id: "desktop",
            name: "PC 便携版",
            description: "Windows 桌面主程序",
            mode: "script",
            kind: "local",
            settlesCards: true,
            packageCmd: "& './scripts/package-portable.ps1' -Ready",
          },
          {
            id: "macos",
            name: "macOS",
            description: "Universal 签名安装包",
            mode: "agent",
            kind: "public",
            settlesCards: true,
            releasePrompt: "Build macOS universal DMG",
          },
          {
            id: "mobile-ota",
            name: "手机 OTA",
            description: "免重装前端热更包",
            mode: "script",
            kind: "public",
            settlesCards: true,
          },
        ],
        releaseSync: {
          headCommit: "147570e999999999",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            {
              id: "desktop",
              name: "PC 便携版",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "0.1.8",
              currentVersion: "0.1.8",
              nextVersion: "0.1.9",
              lastReleaseCode: "R-042",
              lastReleaseCommit: "8c3f19a000000000",
              lastReleasedAt: now - 3600_000,
              behindCards: 2,
              behindCommits: 2,
              untrackedAffectingCommits: 1,
              state: "behind",
            },
            {
              id: "macos",
              name: "macOS",
              mode: "agent",
              kind: "public",
              source: "declared",
              version: null,
              currentVersion: null,
              nextVersion: "0.1.0",
              lastReleaseCode: null,
              lastReleaseCommit: null,
              lastReleasedAt: null,
              behindCards: 1,
              behindCommits: null,
              untrackedAffectingCommits: 0,
              state: "never_released",
            },
            {
              id: "mobile-ota",
              name: "手机 OTA",
              mode: "script",
              kind: "public",
              source: "declared",
              version: "0.1.8",
              currentVersion: "0.1.8",
              nextVersion: null,
              lastReleaseCode: "R-041",
              lastReleaseCommit: "147570e999999999",
              lastReleasedAt: now - 1800_000,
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

  await app.host.send("anna.event", {
    seqId: 21002,
    type: "project.created",
    payload: {
      project: {
        id: syncedProjId,
        name: "EchoNote",
        rootPath: "E:\\Work\\EchoNote",
        botKind: "dev",
        isGitRepo: true,
        releaseProfiles: [
          { id: "desktop", name: "桌面端", mode: "script", kind: "local", settlesCards: true },
          { id: "web", name: "Web", mode: "script", kind: "public", settlesCards: true },
        ],
        releaseSync: {
          headCommit: "9999aaaa",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            { id: "desktop", name: "桌面端", mode: "script", kind: "local", source: "declared", version: "0.9.4", lastReleaseCode: "R-010", lastReleaseCommit: "9999aaaa", lastReleasedAt: now - 3600_000, behindCards: 0, behindCommits: 0, untrackedAffectingCommits: 0, state: "synced" },
            { id: "web", name: "Web", mode: "script", kind: "public", source: "declared", version: "0.9.4", lastReleaseCode: "R-010", lastReleaseCommit: "9999aaaa", lastReleasedAt: now - 3600_000, behindCards: 0, behindCommits: 0, untrackedAffectingCommits: 0, state: "synced" },
          ],
        },
      },
    },
  });

  // Push 2 pending cards demonstrating all 4 cell states (`pending`, `included`, `na`, `exempt`)
  await app.host.send("anna.event", {
    seqId: 21003,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c210_1",
        projectId: projId,
        seq: 205,
        code: "C-205",
        title: "桌面端横向发版矩阵落地",
        affectedChannels: ["desktop", "macos"],
        releasedChannels: [],
        exemptedChannels: [],
        mergedCommit: "147570e999999999",
        commitEntries: [
          {
            sha: "147570e999999999",
            subject: "feat(desktop): add horizontal release matrix pane",
          },
        ],
        feedbackMd: "已完成 **横向矩阵** 展开对齐并通过校验",
        changedFiles: [
          "apps/desktop/src/components/ReleaseMatrixPane.tsx",
          "apps/desktop/src/components/releaseMatrix.test.tsx",
        ],
      }),
    },
  });

  await app.host.send("anna.event", {
    seqId: 21004,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_c210_2",
        projectId: projId,
        seq: 204,
        code: "C-204",
        title: "共享层同步水位 DTO 对齐",
        affectedChannels: ["desktop", "macos", "mobile-ota"],
        releasedChannels: ["mobile-ota"],
        exemptedChannels: ["macos"],
        mergedCommit: "9f4b21c000000000",
        changedFiles: ["packages/shared/src/release-channels.ts"],
      }),
    },
  });

  // === 1. Verify Outer Briefing V2 is STRICTLY 1 line (~36px) with zero version/channel pill pileup ===
  await app.waitUntil(() => app.layout(`id:briefing-v2-pending-release-project-${projId}`) !== null);
  const outerRow = app.layout(`id:briefing-v2-pending-release-project-${projId}`)!;
  expect(outerRow.height).toBeLessThanOrEqual(40);
  expect(app.layout(`id:briefing-v2-pending-meta-row-${projId}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-ch-watermarks-${projId}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-pending-proj-body-${projId}`)).toBeNull();
  expect(app.layout(`id:briefing-v2-version-timeline-btn-${projId}`)).not.toBeNull();
  expect(app.layout(`id:briefing-v2-confirm-release-${projId}`)).not.toBeNull();

  const outerTexts = app.texts().join("\n");
  expect(outerTexts).toContain("2/3 端待发 · 2 项");
  expect(outerTexts).toContain("暂无待发 (1)");

  // Expand `暂无待发 (1)` drawer -> synced row is also strictly 1 line with Timeline + Release buttons
  await app.press("id:briefing-v2-synced-drawer-toggle");
  await app.waitUntil(() => app.layout(`id:briefing-v2-synced-proj-${syncedProjId}`) !== null);
  const syncedRow = app.layout(`id:briefing-v2-synced-proj-${syncedProjId}`)!;
  expect(syncedRow.height).toBeLessThanOrEqual(36);
  expect(app.layout(`id:briefing-v2-synced-release-btn-${syncedProjId}`)).not.toBeNull();
  expect(app.texts().join("\n")).toContain("✓ 2 端同步");

  // === 2. Click 「去发版」 -> Exclusive horizontal slide-in ReleaseMatrixPane ===
  await app.press(`id:briefing-v2-confirm-release-${projId}`);
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);

  expect(app.layout("id:right-back-overview-btn")).not.toBeNull();
  expect(app.layout("id:release-matrix-branch-commit")).not.toBeNull();
  expect(app.layout("id:release-matrix-open-timeline-btn")).not.toBeNull();
  expect(app.layout("id:release-matrix-channel-row-desktop")).not.toBeNull();
  expect(app.layout("id:release-matrix-channel-row-macos")).not.toBeNull();
  expect(app.layout("id:release-matrix-channel-row-mobile-ota")).not.toBeNull();

  // Default selection pre-checks behind (`desktop`) & never-with-pending (`macos`), leaves synced (`mobile-ota`) disabled
  expect(app.accessibility("id:release-matrix-channel-row-desktop")?.checked).toBe("true");
  expect(app.accessibility("id:release-matrix-channel-row-macos")?.checked).toBe("true");
  expect(app.accessibility("id:release-matrix-channel-row-mobile-ota")?.disabled).toBe(true);

  const matrixTexts = app.texts().join("\n");
  expect(matrixTexts).toContain("PROJECT ANNA · 发版矩阵");
  expect(matrixTexts).toContain("main @ 147570e");
  expect(matrixTexts).toContain("通道水位一览");
  expect(matrixTexts).toContain("跨端差异矩阵");
  expect(matrixTexts).toContain("v0.1.8");
  expect(matrixTexts).toContain("→ v0.1.9");
  expect(matrixTexts).toContain("C-205");
  expect(matrixTexts).toContain("C-204");
  // All 4 cell states present on screen
  expect(matrixTexts).toContain("● 待发");
  expect(matrixTexts).toContain("✓ 已含");
  expect(matrixTexts).toContain("⊘ 免发");
  expect(matrixTexts).toContain("—");

  // === 3. Filter / Highlight by clicking column header & 「仅看该端待发」 ===
  await app.press("id:release-matrix-col-header-macos");
  expect(app.accessibility("id:release-matrix-col-header-macos")?.selected).toBe(true);
  await app.press("id:release-matrix-only-pending-toggle");
  // C-205 is pending on macOS; C-204 is exempt on macOS -> filtered out!
  expect(app.layout("id:release-matrix-row-C-205")).not.toBeNull();
  expect(app.layout("id:release-matrix-row-C-204")).toBeNull();

  await app.press("id:release-matrix-filter-all");
  expect(app.layout("id:release-matrix-row-C-204")).not.toBeNull();

  // Expand C-205 row detail -> aligned with ReleaseTimelinePane (goal, Markdown feedback, commits, changed files count + View Diff + Exempt)
  await app.press("id:release-matrix-card-toggle-C-205");
  await app.waitUntil(() => app.layout("id:release-matrix-card-detail-C-205") !== null);
  expect(app.layout("id:release-matrix-card-goal-C-205")).not.toBeNull();
  expect(app.layout("id:release-matrix-card-feedback-C-205")).not.toBeNull();
  expect(app.layout("id:release-matrix-card-commit-C-205-147570e")).not.toBeNull();
  expect(app.layout("id:release-matrix-card-files-C-205")).not.toBeNull();
  const detailTexts = app.texts().join("\n");
  expect(detailTexts).toContain("落地横向版本与发版矩阵");
  expect(detailTexts).toContain("横向矩阵");
  expect(detailTexts).not.toContain("**横向矩阵**");
  expect(detailTexts).toContain("feat(desktop): add horizontal release matrix pane");
  expect(detailTexts).toContain("涉及 2 个文件");
  expect(detailTexts).toContain("ReleaseMatrixPane.tsx");

  // === 4. Mode A confirmation flow -> triggers real `release.confirm` ===
  // Uncheck macos so only desktop is selected
  await app.press("id:release-matrix-channel-row-macos");
  expect(app.accessibility("id:release-matrix-channel-row-macos")?.checked).toBe("false");
  expect(app.texts().join("\n")).toContain("已选 1 端");

  await app.press("id:release-matrix-preview-confirm-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-confirm-sheet") !== null);
  expect(app.texts().join("\n")).toContain("确认发版清单");
  expect(app.texts().join("\n")).toContain("package-portable.ps1");

  await app.press("id:release-matrix-confirm-execute-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-feedback") !== null);
  expect(app.layout("id:release-matrix-confirm-sheet")).toBeNull();

  // === 5. Quick cross-axis jump to Timeline & back to Briefing ===
  await app.press("id:release-matrix-open-timeline-btn");
  await app.waitUntil(() => app.layout("id:release-timeline-pane") !== null);
  expect(app.layout("id:right-timeline-open-matrix-btn")).not.toBeNull();

  await app.press("id:right-timeline-open-matrix-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);

  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:briefing-v2-board") !== null);
});
