import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliSupplyItemDTO } from "@anna/shared";
import {
  CLI_OFFICIAL_URLS,
  CliInstallService,
  autoBindInitialDefaultsFromSupply,
  resolveCliInstallPlan,
} from "../src/cli-supply/cli-install-service.ts";
import { resolveNativeUnixCodexBinary } from "../src/cli-supply/registry.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { DEFAULT_ANNA_BOT_SETTINGS, DEFAULT_MODEL_CATALOG } from "../src/db/repos/settings.repo.ts";
import { EventJournal } from "../src/db/event-journal.ts";

const tempDirs: string[] = [];
const openDbs: AnnaSqlite[] = [];

afterEach(() => {
  while (openDbs.length) {
    openDbs.pop()?.close();
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

function createFreshRepos() {
  const sqlite = new AnnaSqlite(":memory:");
  openDbs.push(sqlite);
  return { sqlite, repos: createRepositories(sqlite), journal: new EventJournal(sqlite) };
}

function makeSupplyItem(
  id: CliSupplyItemDTO["id"],
  opts: { installed: boolean; ready?: boolean; defaultModelId?: string | null; modelIds?: string[] },
): CliSupplyItemDTO {
  const models = (opts.modelIds ?? []).map((mid) => ({
    id: mid,
    label: mid,
    supports1M: true,
    supportsFast: true,
  }));
  return {
    id,
    displayName: id,
    tier: id === "antigravity" || id === "claude" ? "primary" : "optional",
    installed: opts.installed,
    ready: opts.ready ?? opts.installed,
    executablePath: opts.installed ? `/usr/local/bin/${id}` : null,
    version: opts.installed ? "1.0.0" : null,
    preferredTransport: "stream_json",
    supportsAcp: false,
    supportsStreamJson: true,
    supportsNativeFork: true,
    defaultModelId: opts.defaultModelId ?? models[0]?.id ?? null,
    models,
    officialUrl: CLI_OFFICIAL_URLS[id],
  };
}

describe("t112: Zero-Preset Models & Environment-Aware CLI One-Click Install", () => {
  test("fresh DB has zero hardcoded claude-opus-4-6 presets", () => {
    expect(DEFAULT_ANNA_BOT_SETTINGS.modelId).toBe("");
    expect(DEFAULT_MODEL_CATALOG.claude).toEqual([]);
    expect(DEFAULT_MODEL_CATALOG.antigravity).toEqual([]);
    expect(DEFAULT_MODEL_CATALOG.codex).toEqual([]);
    expect(DEFAULT_MODEL_CATALOG.opencode).toEqual([]);

    const { repos } = createFreshRepos();
    const full = repos.settings.getFullSettings();
    expect(full.annaBotSettings.modelId).toBe("");
    expect(full.defaultCaptainModel).toBeUndefined();
    expect(full.favoriteModels).toEqual([]);
    expect(full.modelCatalog.claude).toEqual([]);
  });

  test("autoBindInitialDefaultsFromSupply stays empty when 0 CLIs installed and binds dynamically when ready CLI detected", () => {
    const { repos } = createFreshRepos();

    // 1. Zero CLIs installed -> honest empty state
    const boundEmpty = autoBindInitialDefaultsFromSupply(repos, [
      makeSupplyItem("antigravity", { installed: false }),
      makeSupplyItem("claude", { installed: false }),
      makeSupplyItem("codex", { installed: false }),
      makeSupplyItem("opencode", { installed: false }),
    ]);
    expect(boundEmpty).toBe(false);
    expect(repos.settings.getFullSettings().annaBotSettings.modelId).toBe("");
    expect(repos.settings.getFullSettings().defaultCaptainModel).toBeUndefined();

    // 2. Codex installed & ready -> dynamically binds to codex's first model (never claude-opus-4-6)
    const boundCodex = autoBindInitialDefaultsFromSupply(repos, [
      makeSupplyItem("antigravity", { installed: false }),
      makeSupplyItem("claude", { installed: false }),
      makeSupplyItem("codex", { installed: true, defaultModelId: "gpt-5.4", modelIds: ["gpt-5.4"] }),
      makeSupplyItem("opencode", { installed: false }),
    ]);
    expect(boundCodex).toBe(true);
    const afterBind = repos.settings.getFullSettings();
    expect(afterBind.annaCliDriver).toBe("codex");
    expect(afterBind.defaultCliDriver).toBe("codex");
    expect(afterBind.annaBotSettings.cli).toBe("codex");
    expect(afterBind.annaBotSettings.modelId).toBe("gpt-5.4");
    expect(afterBind.defaultCaptainModel?.cli).toBe("codex");
    expect(afterBind.defaultCaptainModel?.modelId).toBe("gpt-5.4");

    // 3. Subsequent probes never overwrite existing user/bound selection
    const boundAgain = autoBindInitialDefaultsFromSupply(repos, [
      makeSupplyItem("antigravity", { installed: true, defaultModelId: "gemini-4-neon", modelIds: ["gemini-4-neon"] }),
      makeSupplyItem("codex", { installed: true, defaultModelId: "gpt-5.4", modelIds: ["gpt-5.4"] }),
    ]);
    expect(boundAgain).toBe(false);
    expect(repos.settings.getFullSettings().annaBotSettings.modelId).toBe("gpt-5.4");
  });

  test("resolveCliInstallPlan adapts to OS and package managers (macOS Node-less Codex uses native binary)", () => {
    // macOS without Node, with Homebrew -> Codex uses brew cask (native Rust binary)
    const macBrewCodex = resolveCliInstallPlan("codex", {
      platform: "darwin",
      hasBrew: true,
      hasBun: true,
      hasNpm: false,
      hasNode: false,
      hasCurl: true,
      hasPowershell: false,
      hasWinget: false,
      brewPath: "/opt/homebrew/bin/brew",
    });
    expect(macBrewCodex.method).toBe("brew");
    expect(macBrewCodex.command).toBe("brew install --cask codex");
    expect(macBrewCodex.officialUrl).toBe(CLI_OFFICIAL_URLS.codex);

    // macOS without Node and without Homebrew -> Codex uses official native shell installer
    const macCurlCodex = resolveCliInstallPlan("codex", {
      platform: "darwin",
      hasBrew: false,
      hasBun: true,
      hasNpm: false,
      hasNode: false,
      hasCurl: true,
      hasPowershell: false,
      hasWinget: false,
    });
    expect(macCurlCodex.method).toBe("official_script");
    expect(macCurlCodex.command).toContain("https://chatgpt.com/codex/install.sh");

    // Windows PowerShell -> Claude & Antigravity use official PowerShell scripts
    const winClaude = resolveCliInstallPlan("claude", {
      platform: "win32",
      hasBrew: false,
      hasBun: true,
      hasNpm: true,
      hasNode: true,
      hasCurl: false,
      hasPowershell: true,
      hasWinget: true,
    });
    expect(winClaude.method).toBe("official_script");
    expect(winClaude.command).toBe("irm https://claude.ai/install.ps1 | iex");

    const winAgy = resolveCliInstallPlan("antigravity", {
      platform: "win32",
      hasBrew: false,
      hasBun: true,
      hasNpm: true,
      hasNode: true,
      hasCurl: false,
      hasPowershell: true,
      hasWinget: true,
    });
    expect(winAgy.method).toBe("official_script");
    expect(winAgy.command).toBe("irm https://antigravity.google/cli/install.ps1 | iex");
  });

  test("resolveNativeUnixCodexBinary unwraps #!/usr/bin/env node shim to native darwin-arm64 binary", () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-codex-native-"));
    tempDirs.push(dir);
    const shimPath = join(dir, "node_modules", "@openai", "codex", "bin", "codex");
    const nativePath = join(
      dir,
      "node_modules",
      "@openai",
      "codex-darwin-arm64",
      "vendor",
      "aarch64-apple-darwin",
      "codex",
      "codex",
    );
    mkdirSync(join(dir, "node_modules", "@openai", "codex", "bin"), { recursive: true });
    mkdirSync(
      join(dir, "node_modules", "@openai", "codex-darwin-arm64", "vendor", "aarch64-apple-darwin", "codex"),
      { recursive: true },
    );
    writeFileSync(shimPath, "#!/usr/bin/env node\nconsole.log('shim');\n", "utf8");
    writeFileSync(nativePath, "ELF_OR_MACHO_NATIVE_BINARY", "utf8");
    try {
      chmodSync(nativePath, 0o755);
    } catch {
      // windows ignores chmod
    }

    const resolved = resolveNativeUnixCodexBinary(shimPath, "darwin", "arm64");
    expect(resolved).toBe(nativePath);
  });

  test("CliInstallService runs installer, emits live progress, re-probes, and binds initial default model", async () => {
    const { repos, journal } = createFreshRepos();
    let installed = false;
    const emittedStatuses: string[] = [];
    journal.subscribe((ev) => {
      if (ev.type === "cli.installStatus") {
        emittedStatuses.push((ev.payload as { progress: { status: string } }).progress.status);
      }
    });

    const service = new CliInstallService({
      cliRegistry: {
        list: async () => [
          makeSupplyItem("antigravity", { installed: false }),
          makeSupplyItem("claude", { installed: false }),
          makeSupplyItem("codex", {
            installed,
            defaultModelId: installed ? "gpt-5.4" : null,
            modelIds: installed ? ["gpt-5.4"] : [],
          }),
          makeSupplyItem("opencode", { installed: false }),
        ],
      },
      journal,
      resolvePlan: () => ({
        cli: "codex",
        officialUrl: CLI_OFFICIAL_URLS.codex,
        method: "official_script",
        command: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
        argv: ["sh", "-c", "echo ok"],
        platform: "darwin",
      }),
      runInstallCommand: async ({ onOutput }) => {
        onOutput?.("Downloading codex native binary...");
        installed = true;
        return { exitCode: 0, stdout: "Installed codex 0.99.0", stderr: "" };
      },
      onPostInstall: (_cli, drivers) => {
        autoBindInitialDefaultsFromSupply(repos, drivers);
      },
    });

    const res = await service.install("codex");
    expect(res.progress.status).toBe("installed");
    expect(res.driver?.installed).toBe(true);
    expect(emittedStatuses).toContain("installing");
    expect(emittedStatuses).toContain("probing");
    expect(emittedStatuses.at(-1)).toBe("installed");

    // Zero-preset model auto-bound right after first CLI install!
    const full = repos.settings.getFullSettings();
    expect(full.annaCliDriver).toBe("codex");
    expect(full.annaBotSettings.modelId).toBe("gpt-5.4");
    expect(full.defaultCaptainModel?.modelId).toBe("gpt-5.4");
  });
});
