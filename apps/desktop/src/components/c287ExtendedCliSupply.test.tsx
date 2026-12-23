import { expect, open, test } from "nsh/test";
import { CLI_DRIVER_IDS, CLI_OFFICIAL_URLS } from "../../../../packages/shared/src/domain";
import { createCleanSettings } from "../client/defaults";
import { formatMessageHeaderDisplay } from "./ChatView";
import { resolveProviderLogoAsset } from "./Icons";

test("C-287 · clean startup exposes all 12 CLI providers sorted A-Z with zero hardcoded preset models", () => {
  const settings = createCleanSettings();
  expect(settings.providers.map((p) => p.id)).toEqual([...CLI_DRIVER_IDS]);
  for (const prov of settings.providers) {
    expect(prov.models).toEqual([]);
    expect(prov.defaultModelId).toBe("");
    expect(prov.enabled).toBe(false);
    expect(prov.officialUrl).toBe(CLI_OFFICIAL_URLS[prov.id]);
  }

  // Message header display resolves provider icons for all newly added CLIs
  expect(formatMessageHeaderDisplay({ kind: "worker", sender: "W", subtag: "grok · grok-4.20 HIGH" }).cliId).toBe("grok");
  expect(formatMessageHeaderDisplay({ kind: "worker", sender: "W", subtag: "devin · swe-1.5" }).cliId).toBe("devin");
  expect(formatMessageHeaderDisplay({ kind: "worker", sender: "W", subtag: "omp · glm-5.3-flash" }).cliId).toBe("omp");
  expect(formatMessageHeaderDisplay({ kind: "worker", sender: "W", subtag: "pi · claude-sonnet-4" }).cliId).toBe("pi");
  expect(formatMessageHeaderDisplay({ kind: "worker", sender: "W", subtag: "gemini-2.5-pro HIGH" }).cliId).toBe("gemini");
  expect(formatMessageHeaderDisplay({ kind: "worker", sender: "W", subtag: "qwen3-coder" }).cliId).toBe("qwen");
  expect(formatMessageHeaderDisplay({ kind: "worker", sender: "W", subtag: "kimi-k2" }).cliId).toBe("kimi");
  expect(formatMessageHeaderDisplay({ kind: "worker", sender: "W", subtag: "minimax · MiniMax-M2.5" }).cliId).toBe("minimax");
});

test("C-287 · Headless Settings -> Providers renders all 12 CLIs dynamically with honest empty states & missing install guidance", async () => {
  const app = await open("./c287ExtendedCliSupply.fixture.tsx", {
    width: 1440,
    height: 1100,
    platform: "windows",
    reducedMotion: true,
  });
  await app.wait(80);

  await app.press("id:topbar-settings-btn");
  await app.waitUntil(() => app.layout("id:provider-card-grok") !== null);

  // All 11 provider cards render in A-Z vertical order
  let prevY = -1;
  for (const id of CLI_DRIVER_IDS) {
    const box = app.layout(`id:provider-card-${id}`);
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThan(prevY);
    prevY = box!.y;
  }

  const allHeadersText = app.texts().join("\n");
  expect(allHeadersText).toContain("Grok Build");
  expect(allHeadersText).toContain("Devin CLI");
  expect(allHeadersText).toContain("Oh My Pi");
  expect(allHeadersText).toContain("Pi");
  expect(allHeadersText).toContain("Gemini CLI");
  expect(allHeadersText).toContain("Qwen Code");
  expect(allHeadersText).toContain("Kimi Code");
  expect(allHeadersText).toContain("MiniMax Code");
  expect(allHeadersText).not.toContain("vnot installed");

  // 1. Uninstalled CLI (qwen): shows install box with command, installHint, official link & install button
  await app.press("id:provider-card-toggle-qwen");
  expect(app.layout("id:provider-card-body-qwen")).not.toBeNull();
  expect(app.layout("id:provider-install-box-qwen")).not.toBeNull();
  expect(app.layout("id:provider-install-cmd-qwen")).not.toBeNull();
  expect(app.layout("id:provider-install-hint-qwen")).not.toBeNull();
  expect(app.layout("id:provider-official-link-qwen")).not.toBeNull();
  expect(app.layout("id:provider-install-btn-qwen")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("npm install -g @qwen-code/qwen-code@latest");
  await app.press("id:provider-models-toggle-qwen");
  expect(app.layout("id:provider-models-empty-hint-qwen")).not.toBeNull();
  await app.press("id:provider-card-toggle-qwen");

  // 2. Installed but unauthenticated CLI (gemini): no install box, honest 0 models + auth hint
  await app.press("id:provider-card-toggle-gemini");
  expect(app.layout("id:provider-card-body-gemini")).not.toBeNull();
  expect(app.layout("id:provider-install-box-gemini")).toBeNull();
  await app.press("id:provider-models-toggle-gemini");
  expect(app.layout("id:provider-models-empty-hint-gemini")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("已安装但未登录");
  await app.press("id:provider-card-toggle-gemini");

  // 3. Installed & ready native ACP CLI (grok): no install box, real probed models rendered
  await app.press("id:provider-card-toggle-grok");
  expect(app.layout("id:provider-card-body-grok")).not.toBeNull();
  expect(app.layout("id:provider-install-box-grok")).toBeNull();
  await app.press("id:provider-models-toggle-grok");
  expect(app.layout("id:model-default-grok-grok-4.20")).not.toBeNull();
  expect(app.layout("id:model-default-grok-grok-code-fast-1")).not.toBeNull();
  await app.press("id:provider-card-toggle-grok");

  // 4. Installed & ready Pi CLI (stream-json): real probed models rendered
  await app.press("id:provider-card-toggle-pi");
  expect(app.layout("id:provider-card-body-pi")).not.toBeNull();
  expect(app.layout("id:provider-install-box-pi")).toBeNull();
  await app.press("id:provider-models-toggle-pi");
  expect(app.layout("id:model-default-pi-anthropic/claude-sonnet-4")).not.toBeNull();
});

test("C-289 · ProviderLogo resolves official light/dark brand assets for all 12 CLI drivers", () => {
  const themeAdaptiveIds = new Set(["devin", "grok", "kimi", "minimax", "opencode", "qwen"]);
  for (const id of CLI_DRIVER_IDS) {
    const lightAsset = resolveProviderLogoAsset(id, "light");
    const darkAsset = resolveProviderLogoAsset(id, "dark");
    expect(lightAsset).toBeTruthy();
    expect(darkAsset).toBeTruthy();
    if (themeAdaptiveIds.has(id)) {
      expect(darkAsset).not.toBe(lightAsset);
    } else {
      expect(darkAsset).toBe(lightAsset);
    }
  }
});
