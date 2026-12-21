import { expect, open, test } from "nsh/test";
import { en, zh } from "../i18n";
import { getThemePalette } from "../theme/nord";

const CJK_RE = /[\u4e00-\u9fff]/;

function normHex(c: unknown): string {
  if (typeof c !== "string") return "";
  const clean = c.trim().toLowerCase();
  // Strip opaque alpha suffix `#rrggbbff` -> `#rrggbb` for clean comparison with palette tokens
  return clean.length === 9 && clean.endsWith("ff") ? clean.slice(0, 7) : clean;
}

test("C-221 i18n keys exist in zh and en with zero CJK leaks in English", () => {
  const keys = [
    "rightPane.backToTimeline",
    "rightPane.backToTimelineA11y",
    "rightPane.backToMatrix",
    "rightPane.backToMatrixA11y",
    "modal.mergeSummaryPrefix",
    "modal.mergeSummarySuffix",
  ] as const;
  for (const k of keys) {
    expect(zh[k].length).toBeGreaterThan(0);
    expect(en[k].length).toBeGreaterThan(0);
    expect(CJK_RE.test(en[k])).toBe(false);
  }
  expect(zh["rightPane.backToTimeline"]).toBe("返回时间线");
  expect(en["rightPane.backToTimeline"]).toBe("Back to Timeline");
  expect(zh["rightPane.backToMatrix"]).toBe("返回发版矩阵");
  expect(en["rightPane.backToMatrix"]).toBe("Back to Matrix");
});

test("C-221 chk_132 & chk_133: Settings Providers/Tools/MCP/Remote unify on Plugin-style single-row collapsible cards and neutral tool status bars", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 1100,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");

  // 1. Providers tab: default collapsed, has right-side chevron button, expands & collapses cleanly
  await app.press("id:settings-tab-providers");
  expect(app.layout("id:provider-card-claude")).not.toBeNull();
  expect(app.layout("id:provider-card-expand-claude")).not.toBeNull();
  expect(app.layout("id:provider-card-body-claude")).toBeNull();
  await app.press("id:provider-card-expand-claude");
  expect(app.layout("id:provider-card-body-claude")).not.toBeNull();
  await app.press("id:provider-card-expand-claude");
  expect(app.layout("id:provider-card-body-claude")).toBeNull();

  // 2. Tools tab: FastSH, huacnlee/cargo, and custom CLI tools all default collapsed with right-side chevron
  await app.press("id:settings-tab-fastsh");
  expect(app.layout("id:fastsh-card-expand")).not.toBeNull();
  expect(app.layout("id:cargo-tool-card-expand")).not.toBeNull();
  expect(app.layout("id:custom-tool-expand-uv-python")).not.toBeNull();
  expect(app.layout("id:fastsh-card-body")).toBeNull();
  expect(app.layout("id:cargo-tool-card-body")).toBeNull();
  expect(app.layout("id:custom-tool-body-uv-python")).toBeNull();

  // Expand FastSH & Cargo, enable both, and verify active banners have neutral fine border (no green fill/border)
  await app.press("id:fastsh-card-expand");
  await app.press("id:cargo-tool-card-expand");
  await app.host.send("anna.fastshStatus", {
    supported: true,
    installed: true,
    enabled: true,
    source: "managed",
    binaryPath: "C:\\Users\\demo\\.anna\\bin\\fastsh.exe",
    version: "0.4.2",
    pendingRunningWorkers: 0,
  });
  await app.host.send("anna.cargoToolStatus", {
    supported: true,
    installed: true,
    enabled: true,
    version: "0.103.0-2",
  });

  expect(app.layout("id:fastsh-active-status-banner")).not.toBeNull();
  expect(app.layout("id:cargo-tool-active-banner")).not.toBeNull();

  const lightPal = getThemePalette("light", "nord", "frost", 6);
  const checkNeutralBanner = (bannerId: string, metaId: string, pal: ReturnType<typeof getThemePalette>) => {
    const bannerStyle = app.viewStyle(bannerId);
    const metaStyle = app.viewStyle(metaId);
    expect(bannerStyle).not.toBeNull();
    expect(metaStyle).not.toBeNull();
    expect(normHex(bannerStyle?.backgroundColor)).toBe(normHex(metaStyle?.backgroundColor));
    expect(normHex(bannerStyle?.borderColors?.[0])).toBe(normHex(metaStyle?.borderColors?.[0]));
    expect(normHex(bannerStyle?.backgroundColor)).not.toBe(normHex(pal.greenTint));
    expect(normHex(bannerStyle?.borderColors?.[0])).not.toBe(normHex(pal.greenText));
  };

  checkNeutralBanner("id:fastsh-active-status-banner", "id:fastsh-meta-strip", lightPal);
  checkNeutralBanner("id:cargo-tool-active-banner", "id:cargo-tool-meta-strip", lightPal);

  // Switch to dark mode and confirm neutral fine border holds in dark theme too
  await app.press("id:topbar-theme-toggle");
  const darkPal = getThemePalette("dark", "nord", "frost", 6);
  checkNeutralBanner("id:fastsh-active-status-banner", "id:fastsh-meta-strip", darkPal);
  checkNeutralBanner("id:cargo-tool-active-banner", "id:cargo-tool-meta-strip", darkPal);
  await app.press("id:topbar-theme-toggle");

  // 3. MCP tab: server cards default collapsed with chevron, expand reveals endpoint & actions
  await app.press("id:settings-tab-mcp");
  expect(app.layout("id:mcp-server-expand-mcp_demo_context7")).not.toBeNull();
  expect(app.layout("id:mcp-server-body-mcp_demo_context7")).toBeNull();
  await app.press("id:mcp-server-expand-mcp_demo_context7");
  expect(app.layout("id:mcp-server-body-mcp_demo_context7")).not.toBeNull();

  // 4. Remote tab: paired devices & remote peers default collapsed with chevron
  await app.press("id:settings-tab-remote");
  expect(app.layout("id:remote-device-expand-dev_demo_iphone")).not.toBeNull();
  expect(app.layout("id:remote-device-body-dev_demo_iphone")).toBeNull();
  await app.press("id:remote-device-expand-dev_demo_iphone");
  expect(app.layout("id:remote-device-body-dev_demo_iphone")).not.toBeNull();
  await app.press("id:remote-device-expand-dev_demo_iphone");
  expect(app.layout("id:remote-device-body-dev_demo_iphone")).toBeNull();

  expect(app.layout("id:remote-peer-expand-peer_demo_studio")).not.toBeNull();
  expect(app.layout("id:remote-peer-body-peer_demo_studio")).toBeNull();
  await app.press("id:remote-peer-expand-peer_demo_studio");
  expect(app.layout("id:remote-peer-body-peer_demo_studio")).not.toBeNull();
});

test("C-221 chk_134: Timeline/Matrix -> View Diff returns to parent view with localized label, and diff line counts render +green / -red", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 980,
    platform: "windows",
  });

  const projA = "proj-c221-alpha";
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 22101,
    type: "project.created",
    payload: {
      project: {
        id: projA,
        name: "AlphaC221",
        path: "E:\\Work\\AlphaC221",
        kind: "dev",
        isGitRepo: true,
        releaseProfiles: [
          { id: "desktop", name: "Desktop", mode: "script", kind: "local", settlesCards: true, version: "0.1.9" },
          { id: "mobile-ota", name: "Mobile OTA", mode: "script", kind: "public", settlesCards: true, version: "0.1.8" },
        ],
        releaseSync: {
          headCommit: "abcdef1234567890",
          hasManifest: true,
          sniffAvailable: false,
          channels: [
            {
              id: "desktop",
              name: "Desktop",
              mode: "script",
              kind: "local",
              source: "declared",
              version: "0.1.9",
              lastReleaseCode: "R-010",
              lastReleaseCommit: "1111222233334444",
              lastReleasedAt: now - 3600_000,
              behindCards: 1,
              behindCommits: 1,
              untrackedAffectingCommits: 0,
              state: "behind",
            },
            {
              id: "mobile-ota",
              name: "Mobile OTA",
              mode: "script",
              kind: "public",
              source: "declared",
              version: "0.1.8",
              lastReleaseCode: "R-009",
              lastReleaseCommit: "1111222233334444",
              lastReleasedAt: now - 7200_000,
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
    seqId: 22102,
    type: "taskCard.created",
    payload: {
      card: {
        id: "tc_c221_1",
        projectId: projA,
        seq: 221,
        code: "C-221",
        title: "Unify settings & diff colors",
        kind: "code",
        status: "merged_unreleased",
        subAgentId: "w-1",
        workerCode: "UI-POLISH",
        cli: "antigravity",
        model: "gemini-4-neon",
        thinking: "high",
        contextWindow: null,
        summary: "Unify settings & diff colors",
        liveSummary: null,
        feedbackMd: "Done",
        verifyPassed: true,
        changedFiles: ["apps/desktop/src/components/RightPane.tsx"],
        commits: ["abcdef1234567890"],
        commitEntries: [{ sha: "abcdef1234567890", subject: "feat(desktop): [C-221] polish" }],
        diffAdd: 128,
        diffDel: 42,
        affectedChannels: ["desktop"],
        releasedChannels: [],
        exemptChannels: [],
        checklist: [],
        mergedCommit: "abcdef1234567890",
        releaseId: null,
        mergedAt: now - 600_000,
        releasedAt: null,
        archivedAt: null,
        createdAt: now - 3600_000,
        updatedAt: now - 600_000,
      },
    },
  });

  // 1. Open Release Timeline -> verify +128 (green) / -42 (red)
  await app.waitUntil(() => app.layout(`id:briefing-v2-version-timeline-btn-${projA}`) !== null);
  await app.press(`id:briefing-v2-version-timeline-btn-${projA}`);
  await app.waitUntil(() => app.layout("id:release-timeline-pane") !== null);

  expect(app.layout("id:release-timeline-card-diff-add-tc_c221_1")).not.toBeNull();
  expect(app.layout("id:release-timeline-card-diff-del-tc_c221_1")).not.toBeNull();
  const addSpan = app.spanStyle("id:release-timeline-card-diff-add-tc_c221_1 >> text:+128");
  const delSpan = app.spanStyle("id:release-timeline-card-diff-del-tc_c221_1 >> text:-42");
  const lightPal = getThemePalette("light", "nord", "frost", 6);
  expect(normHex(addSpan?.color)).toBe(normHex(lightPal.greenText));
  expect(normHex(delSpan?.color)).toBe(normHex(lightPal.redText));
  expect(normHex(addSpan?.color)).not.toBe(normHex(delSpan?.color));

  // Verify dark mode also renders distinct green/red
  await app.press("id:topbar-theme-toggle");
  const darkPal = getThemePalette("dark", "nord", "frost", 6);
  expect(normHex(app.spanStyle("id:release-timeline-card-diff-add-tc_c221_1 >> text:+128")?.color)).toBe(
    normHex(darkPal.greenText),
  );
  expect(normHex(app.spanStyle("id:release-timeline-card-diff-del-tc_c221_1 >> text:-42")?.color)).toBe(
    normHex(darkPal.redText),
  );
  await app.press("id:topbar-theme-toggle");

  // 2. Drill Timeline -> View Diff -> top back button says 「返回时间线」 & active file bar stats are +green / -red
  await app.press("id:release-timeline-card-diff-tc_c221_1");
  await app.waitUntil(() => app.layout("id:right-pane-slot-diff") !== null);
  expect(app.layout("id:right-back-label")).not.toBeNull();
  expect(app.texts()).toContain("返回时间线");

  if (app.layout("id:diff-active-file-stat-add") !== null) {
    const fAdd = app.spanStyle("id:diff-active-file-stat-add >> text:+");
    const fDel = app.spanStyle("id:diff-active-file-stat-del >> text:-");
    expect(normHex(fAdd?.color)).toBe(normHex(lightPal.greenText));
    expect(normHex(fDel?.color)).toBe(normHex(lightPal.redText));
  }

  // Click back -> returns to Release Timeline (NOT Briefing!)
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:release-timeline-pane") !== null);

  // 3. Jump Timeline -> Release Matrix -> expand C-221 -> View Diff -> top back button says 「返回发版矩阵」
  await app.press("id:right-timeline-open-matrix-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);
  await app.press("id:release-matrix-card-toggle-C-221");
  await app.waitUntil(() => app.layout("id:release-matrix-card-diff-C-221") !== null);
  await app.press("id:release-matrix-card-diff-C-221");
  await app.waitUntil(() => app.layout("id:right-pane-slot-diff") !== null);
  expect(app.texts()).toContain("返回发版矩阵");

  // Click back -> returns to Release Matrix (NOT Briefing!)
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:release-matrix-pane") !== null);

  // Switch to English & verify Timeline -> Diff shows "Back to Timeline"
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-lang-en");
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout(`id:briefing-v2-version-timeline-btn-${projA}`) !== null);
  await app.press(`id:briefing-v2-version-timeline-btn-${projA}`);
  await app.waitUntil(() => app.layout("id:release-timeline-pane") !== null);
  await app.press("id:release-timeline-card-diff-tc_c221_1");
  await app.waitUntil(() => app.layout("id:right-pane-slot-diff") !== null);
  expect(app.texts()).toContain("Back to Timeline");
});
