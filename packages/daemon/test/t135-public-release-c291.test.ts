import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ANNA_APP_VERSION, ANNA_DAEMON_VERSION } from "@anna/shared";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

describe("T135: C-291 Public Release v0.1.01 sanitization, Frame-0 flag injection, version bump & website Changelog", () => {
  test("1. Version is bumped cleanly to 0.1.01 across shared, desktop nsh.json, SettingsAboutTab & annaClient", () => {
    expect(ANNA_APP_VERSION).toBe("0.1.01");
    expect(ANNA_DAEMON_VERSION).toBe("0.1.01");

    const nshJson = JSON.parse(readFileSync(join(REPO_ROOT, "apps/desktop/nsh.json"), "utf8")) as {
      version: string;
    };
    expect(nshJson.version).toBe("0.1.01");

    const aboutSrc = readFileSync(
      join(REPO_ROOT, "apps/desktop/src/components/SettingsAboutTab.tsx"),
      "utf8",
    );
    expect(aboutSrc).toContain('export const ANNA_DESKTOP_VERSION = "0.1.01";');

    const clientSrc = readFileSync(
      join(REPO_ROOT, "apps/desktop/src/client/annaClient.ts"),
      "utf8",
    );
    expect(clientSrc).toContain('clientVersion: "0.1.01"');
  });

  test("2. package-portable.ps1 injects __ANNA_PUBLIC_RELEASE__ before nsh build & omits local paths from public build-meta.json", () => {
    const pkgSrc = readFileSync(join(REPO_ROOT, "scripts/package-portable.ps1"), "utf8");
    const stampIdx = pkgSrc.indexOf("export const ANNA_PUBLIC_RELEASE_BUILD = true;");
    const buildIdx = pkgSrc.indexOf("nsh build --release");
    expect(stampIdx).toBeGreaterThan(0);
    expect(buildIdx).toBeGreaterThan(stampIdx);
    // Restores original file in finally block
    expect(pkgSrc).toContain("[System.IO.File]::WriteAllText($PublicFlagPath, $OrigPublicFlag");
    // Only writes sourceRepoPath & installDir when NOT public release
    expect(pkgSrc).toContain("if (-not $IsPublicReleaseBuild)");
    expect(pkgSrc).toContain("$MetaObj.sourceRepoPath = $SourceRepo");
    expect(pkgSrc).toContain("$MetaObj.installDir = $MetaInstallDir");

    const appEntry = readFileSync(join(REPO_ROOT, "apps/desktop/App.tsx"), "utf8");
    expect(appEntry.startsWith('import "./src/publicReleaseFlag";')).toBe(true);

    const flagSrc = readFileSync(join(REPO_ROOT, "apps/desktop/src/publicReleaseFlag.ts"), "utf8");
    expect(flagSrc).toContain("export const ANNA_PUBLIC_RELEASE_BUILD = false;");
    expect(flagSrc).toContain("__ANNA_PUBLIC_RELEASE__");

    const upgradeSrc = readFileSync(join(REPO_ROOT, "scripts/upgrade-portable.ps1"), "utf8");
    expect(upgradeSrc).toContain('$IsPublicMeta = $DeployedMeta.releaseChannel -eq "public"');
    expect(upgradeSrc).toContain("if (-not $IsPublicMeta)");
  });

  test("3. About hides V2 badges in public/disabled builds & Orchestration hides strictMemoryInjectionGuard when v2Memory=false", () => {
    const aboutSrc = readFileSync(
      join(REPO_ROOT, "apps/desktop/src/components/SettingsAboutTab.tsx"),
      "utf8",
    );
    expect(aboutSrc).toContain("const showFeatureFlagsRow = () =>");
    expect(aboutSrc).toContain("!isPublicReleaseBuild()");
    expect(aboutSrc).toContain("<If when={showFeatureFlagsRow()}>");

    const orchSrc = readFileSync(
      join(REPO_ROOT, "apps/desktop/src/components/SettingsOrchestrationTab.tsx"),
      "utf8",
    );
    expect(orchSrc).toContain("<If when={store.featureFlags().v2Memory === true}>");
    expect(orchSrc).toContain('testID="adv-sec-memory-guard-toggle"');
  });

  test("4. Website Changelog includes Windows-only v0.1.01, retains v0.1.00, marks 7 CLIs Beta, and leaks ZERO V2 terms", () => {
    const html = readFileSync(join(REPO_ROOT, "apps/website/index.html"), "utf8");
    const dataJs = readFileSync(join(REPO_ROOT, "apps/website/data.js"), "utf8");
    const appJs = readFileSync(join(REPO_ROOT, "apps/website/app.js"), "utf8");

    expect(html).toContain('id="btn-changelog-toggle"');
    expect(html).toContain('id="changelog-sheet"');
    expect(appJs).toContain("openChangelogSheet");
    expect(appJs).toContain("renderChangelogList");

    // Evaluate data.js in isolated sandbox to validate structured bilingual entries
    const win: { ANNA_SITE_DATA?: { CHANGELOG_RELEASES?: Array<Record<string, unknown>> } } = {};
    new Function("window", dataJs)(win);
    const releases = win.ANNA_SITE_DATA?.CHANGELOG_RELEASES ?? [];
    expect(releases.length).toBeGreaterThanOrEqual(2);

    const v101 = releases.find((r) => r.version === "v0.1.01") as {
      platforms: string[];
      isLatest: boolean;
      zh: { headline: string; items: Array<{ title: string; badge?: string; desc: string }> };
      en: { headline: string; items: Array<{ title: string; badge?: string; desc: string }> };
    };
    const v100 = releases.find((r) => r.version === "v0.1.00") as { platforms: string[] };
    expect(v101).toBeDefined();
    expect(v100).toBeDefined();
    // Strict honest release rule: v0.1.01 MUST ONLY list Windows!
    expect(v101.isLatest).toBe(true);
    expect(v101.platforms).toEqual(["Windows"]);
    expect(v100.platforms).toContain("macOS");
    expect(v100.platforms).toContain("Android");
    expect(v101.zh.items.some((i) => i.badge === "beta" && i.title.includes("7"))).toBe(true);
    expect(v101.en.items.some((i) => i.badge === "beta" && i.title.includes("7"))).toBe(true);

    // Zero mention of masked Memory V2 / Orchestration V2
    const combined = `${html}\n${dataJs}\n${appJs}`;
    for (const forbidden of [
      "记忆 V2",
      "编排 V2",
      "Memory V2",
      "Orchestration V2",
      "memory_nodes",
      "joinGroup",
      "ResultEnvelope",
    ]) {
      expect(combined).not.toContain(forbidden);
    }
  });
});
