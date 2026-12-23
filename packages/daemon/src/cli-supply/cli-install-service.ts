import {
  CLI_OFFICIAL_URLS,
  type CliDriverId,
  type CliInstallPlanDTO,
  type CliInstallProgressDTO,
  type CliSupplyItemDTO,
} from "@anna/shared";
export { CLI_OFFICIAL_URLS };
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import { Win32ProcessTreeGuard } from "../harness/win32-job.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";
import { resolveWindowsCliExecutable, type CliSupplyRegistry } from "./registry.ts";

/**
 * Zero-preset initial binding: when a fresh install has no configured ANNA / default captain model
 * (`modelId === ""`), dynamically binds them to the first locally installed, ready, enabled CLI
 * (preferring one that already has an active logged-in account). When no CLI is installed, leaves
 * settings in an honest empty state (`modelId: ""` / `defaultCaptainModel` unset).
 */
export function autoBindInitialDefaultsFromSupply(
  repos: Pick<Repositories, "settings" | "cliAccounts">,
  cliSupply: readonly CliSupplyItemDTO[],
): boolean {
  const settings = repos.settings.getFullSettings();
  const systemState = repos.settings.get();
  // Never switch annaCliDriver away from an already-active conversation session.
  const annaNeedsBind = !settings.annaBotSettings.modelId?.trim() && !systemState.annaExternalSid;
  const captainNeedsBind = !settings.defaultCaptainModel?.modelId?.trim();
  if (!annaNeedsBind && !captainNeedsBind) return false;

  const readyDrivers = cliSupply.filter(
    (d) =>
      d.installed &&
      d.ready &&
      d.models.length > 0 &&
      settings.providerConfigs?.[d.id]?.enabled !== false,
  );
  if (readyDrivers.length === 0) return false;

  // Prefer a driver that already has an active logged-in account on this machine.
  const loggedInDriver = readyDrivers.find((d) => {
    try {
      const accounts = repos.cliAccounts.listByDriver(d.id);
      return accounts.some((a) => a.isActive);
    } catch {
      return false;
    }
  });
  const chosen = loggedInDriver ?? readyDrivers[0]!;
  const firstModelId = chosen.defaultModelId?.trim() || chosen.models[0]?.id?.trim() || "";
  if (!firstModelId) return false;

  repos.settings.updateFullSettings({
    ...(annaNeedsBind
      ? {
          defaultCliDriver: chosen.id,
          annaCliDriver: chosen.id,
          annaBotSettings: {
            cli: chosen.id,
            modelId: firstModelId,
          },
        }
      : {}),
    ...(captainNeedsBind
      ? {
          defaultCaptainModel: {
            cli: chosen.id,
            provider: chosen.id,
            modelId: firstModelId,
            model: firstModelId,
            thinking: "high",
            context: "200k",
            contextWindow: "200k",
            fast: false,
            fastMode: false,
          },
        }
      : {}),
  });
  return true;
}

export interface CliInstallEnvironment {
  platform: NodeJS.Platform;
  hasBrew: boolean;
  hasBun: boolean;
  hasNpm: boolean;
  hasNode: boolean;
  hasCurl: boolean;
  hasPowershell: boolean;
  hasWinget: boolean;
  bunPath?: string | null;
  npmPath?: string | null;
  brewPath?: string | null;
  powershellPath?: string | null;
  wingetPath?: string | null;
}

export function detectCliInstallEnvironment(
  platform: NodeJS.Platform = process.platform,
  whichFn: (bin: string) => string | null = (bin) => Bun.which(bin),
): CliInstallEnvironment {
  const brewPath = whichFn("brew");
  const bunPath = whichFn("bun");
  const npmPath = whichFn("npm");
  const nodePath = whichFn("node");
  const curlPath = whichFn("curl");
  const powershellPath =
    platform === "win32" ? (whichFn("powershell.exe") ?? whichFn("pwsh") ?? "powershell.exe") : null;
  const wingetPath = platform === "win32" ? whichFn("winget") : null;

  return {
    platform,
    hasBrew: Boolean(brewPath),
    hasBun: Boolean(bunPath),
    hasNpm: Boolean(npmPath),
    hasNode: Boolean(nodePath),
    hasCurl: Boolean(curlPath),
    hasPowershell: Boolean(powershellPath),
    hasWinget: Boolean(wingetPath),
    bunPath,
    npmPath,
    brewPath,
    powershellPath,
    wingetPath,
  };
}

/**
 * Resolves the OS- and environment-aware official install command for a CLI provider.
 * Prefers official standalone/native installers over Node-dependent shims (especially
 * on macOS/Linux without Node where Codex must use native binaries).
 */
export function resolveCliInstallPlan(
  cli: CliDriverId,
  env: CliInstallEnvironment = detectCliInstallEnvironment(),
): CliInstallPlanDTO {
  const officialUrl = CLI_OFFICIAL_URLS[cli];
  const { platform } = env;
  const bunBin = env.bunPath || "bun";
  const npmBin = env.npmPath || "npm";
  const brewBin = env.brewPath || "brew";
  const psBin = env.powershellPath || "powershell.exe";
  const wingetBin = env.wingetPath || "winget";

  switch (cli) {
    case "claude": {
      if (platform === "win32") {
        if (env.hasPowershell) {
          const command = "irm https://claude.ai/install.ps1 | iex";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: [psBin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @anthropic-ai/claude-code",
            argv: [bunBin, "install", "-g", "@anthropic-ai/claude-code"],
            platform,
          };
        }
        if (env.hasNpm) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g @anthropic-ai/claude-code",
            argv: [npmBin, "install", "-g", "@anthropic-ai/claude-code"],
            platform,
          };
        }
      } else {
        if (env.hasCurl) {
          const command = "curl -fsSL https://claude.ai/install.sh | bash";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["bash", "-lc", command],
            platform,
          };
        }
        if (platform === "darwin" && env.hasBrew) {
          return {
            cli,
            officialUrl,
            method: "brew",
            command: "brew install --cask claude-code",
            argv: [brewBin, "install", "--cask", "claude-code"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @anthropic-ai/claude-code",
            argv: [bunBin, "install", "-g", "@anthropic-ai/claude-code"],
            platform,
          };
        }
        if (env.hasNpm && env.hasNode) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g @anthropic-ai/claude-code",
            argv: [npmBin, "install", "-g", "@anthropic-ai/claude-code"],
            platform,
          };
        }
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "antigravity": {
      if (platform === "win32") {
        if (env.hasPowershell) {
          const command = "irm https://antigravity.google/cli/install.ps1 | iex";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: [psBin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
            platform,
          };
        }
      } else if (env.hasCurl) {
        const command = "curl -fsSL https://antigravity.google/cli/install.sh | bash";
        return {
          cli,
          officialUrl,
          method: "official_script",
          command,
          argv: ["bash", "-lc", command],
          platform,
        };
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "codex": {
      if (platform === "darwin") {
        // Prefer Homebrew cask or official native Rust installer so macOS without Node never hits `env: node`.
        if (env.hasBrew) {
          return {
            cli,
            officialUrl,
            method: "brew",
            command: "brew install --cask codex",
            argv: [brewBin, "install", "--cask", "codex"],
            platform,
          };
        }
        if (env.hasCurl) {
          const command = "curl -fsSL https://chatgpt.com/codex/install.sh | sh";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["sh", "-c", command],
            platform,
          };
        }
        if (env.hasNpm && env.hasNode) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g @openai/codex",
            argv: [npmBin, "install", "-g", "@openai/codex"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @openai/codex",
            argv: [bunBin, "install", "-g", "@openai/codex"],
            platform,
          };
        }
      } else if (platform === "win32") {
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @openai/codex",
            argv: [bunBin, "install", "-g", "@openai/codex"],
            platform,
          };
        }
        if (env.hasNpm) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g @openai/codex",
            argv: [npmBin, "install", "-g", "@openai/codex"],
            platform,
          };
        }
        if (env.hasWinget) {
          return {
            cli,
            officialUrl,
            method: "winget",
            command: "winget install --id OpenAI.Codex --accept-source-agreements --accept-package-agreements",
            argv: [
              wingetBin,
              "install",
              "--id",
              "OpenAI.Codex",
              "--accept-source-agreements",
              "--accept-package-agreements",
            ],
            platform,
          };
        }
      } else {
        // Linux: prefer official native Rust installer (zero Node dependency)
        if (env.hasCurl) {
          const command = "curl -fsSL https://chatgpt.com/codex/install.sh | sh";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["sh", "-c", command],
            platform,
          };
        }
        if (env.hasBrew) {
          return {
            cli,
            officialUrl,
            method: "brew",
            command: "brew install --cask codex",
            argv: [brewBin, "install", "--cask", "codex"],
            platform,
          };
        }
        if (env.hasNpm && env.hasNode) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g @openai/codex",
            argv: [npmBin, "install", "-g", "@openai/codex"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @openai/codex",
            argv: [bunBin, "install", "-g", "@openai/codex"],
            platform,
          };
        }
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "opencode": {
      if (platform === "win32") {
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g opencode-ai",
            argv: [bunBin, "install", "-g", "opencode-ai"],
            platform,
          };
        }
        if (env.hasNpm) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g opencode-ai",
            argv: [npmBin, "install", "-g", "opencode-ai"],
            platform,
          };
        }
        if (env.hasWinget) {
          return {
            cli,
            officialUrl,
            method: "winget",
            command: "winget install --id SST.opencode --accept-source-agreements --accept-package-agreements",
            argv: [
              wingetBin,
              "install",
              "--id",
              "SST.opencode",
              "--accept-source-agreements",
              "--accept-package-agreements",
            ],
            platform,
          };
        }
      } else {
        if (env.hasCurl) {
          const command = "curl -fsSL https://opencode.ai/install | bash";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["bash", "-lc", command],
            platform,
          };
        }
        if (env.hasBrew) {
          return {
            cli,
            officialUrl,
            method: "brew",
            command: "brew install anomalyco/tap/opencode",
            argv: [brewBin, "install", "anomalyco/tap/opencode"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g opencode-ai",
            argv: [bunBin, "install", "-g", "opencode-ai"],
            platform,
          };
        }
        if (env.hasNpm && env.hasNode) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g opencode-ai",
            argv: [npmBin, "install", "-g", "opencode-ai"],
            platform,
          };
        }
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "grok": {
      if (platform === "win32") {
        if (env.hasPowershell) {
          const command = "irm https://x.ai/cli/install.ps1 | iex";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: [psBin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
            platform,
          };
        }
      } else if (env.hasCurl) {
        const command = "curl -fsSL https://x.ai/cli/install.sh | bash";
        return {
          cli,
          officialUrl,
          method: "official_script",
          command,
          argv: ["bash", "-lc", command],
          platform,
        };
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "devin": {
      if (platform === "win32") {
        if (env.hasPowershell) {
          const command = "irm https://static.devin.ai/cli/setup.ps1 | iex";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: [psBin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g devin",
            argv: [bunBin, "install", "-g", "devin"],
            platform,
          };
        }
        if (env.hasNpm) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g devin",
            argv: [npmBin, "install", "-g", "devin"],
            platform,
          };
        }
      } else {
        if (env.hasCurl) {
          const command = "curl -fsSL https://cli.devin.ai/install.sh | bash";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["bash", "-lc", command],
            platform,
          };
        }
        if (env.hasNpm && env.hasNode) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g devin",
            argv: [npmBin, "install", "-g", "devin"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g devin",
            argv: [bunBin, "install", "-g", "devin"],
            platform,
          };
        }
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "omp": {
      if (platform === "win32") {
        if (env.hasPowershell) {
          const command = "irm https://omp.sh/install.ps1 | iex";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: [psBin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @oh-my-pi/pi-coding-agent",
            argv: [bunBin, "install", "-g", "@oh-my-pi/pi-coding-agent"],
            platform,
          };
        }
      } else {
        if (env.hasCurl) {
          const command = "curl -fsSL https://omp.sh/install | sh";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["sh", "-c", command],
            platform,
          };
        }
        if (env.hasBrew) {
          return {
            cli,
            officialUrl,
            method: "brew",
            command: "brew install can1357/tap/omp",
            argv: [brewBin, "install", "can1357/tap/omp"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @oh-my-pi/pi-coding-agent",
            argv: [bunBin, "install", "-g", "@oh-my-pi/pi-coding-agent"],
            platform,
          };
        }
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "pi": {
      if (platform === "win32") {
        if (env.hasPowershell) {
          const command = "irm https://pi.dev/install.ps1 | iex";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: [psBin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
            platform,
          };
        }
        if (env.hasNpm) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g --ignore-scripts @earendil-works/pi-coding-agent",
            argv: [npmBin, "install", "-g", "--ignore-scripts", "@earendil-works/pi-coding-agent"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @earendil-works/pi-coding-agent",
            argv: [bunBin, "install", "-g", "@earendil-works/pi-coding-agent"],
            platform,
          };
        }
      } else {
        if (env.hasCurl) {
          const command = "curl -fsSL https://pi.dev/install.sh | sh";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["sh", "-c", command],
            platform,
          };
        }
        if (env.hasNpm && env.hasNode) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g --ignore-scripts @earendil-works/pi-coding-agent",
            argv: [npmBin, "install", "-g", "--ignore-scripts", "@earendil-works/pi-coding-agent"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @earendil-works/pi-coding-agent",
            argv: [bunBin, "install", "-g", "@earendil-works/pi-coding-agent"],
            platform,
          };
        }
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "gemini": {
      if (platform !== "win32" && env.hasBrew) {
        return {
          cli,
          officialUrl,
          method: "brew",
          command: "brew install gemini-cli",
          argv: [brewBin, "install", "gemini-cli"],
          platform,
        };
      }
      if (env.hasNpm && (platform === "win32" || env.hasNode)) {
        return {
          cli,
          officialUrl,
          method: "npm",
          command: "npm install -g @google/gemini-cli",
          argv: [npmBin, "install", "-g", "@google/gemini-cli"],
          platform,
        };
      }
      if (env.hasBun) {
        return {
          cli,
          officialUrl,
          method: "bun",
          command: "bun install -g @google/gemini-cli",
          argv: [bunBin, "install", "-g", "@google/gemini-cli"],
          platform,
        };
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "qwen": {
      if (platform === "win32") {
        if (env.hasPowershell) {
          const command =
            "irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: [psBin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
            platform,
          };
        }
        if (env.hasNpm) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g @qwen-code/qwen-code@latest",
            argv: [npmBin, "install", "-g", "@qwen-code/qwen-code@latest"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @qwen-code/qwen-code@latest",
            argv: [bunBin, "install", "-g", "@qwen-code/qwen-code@latest"],
            platform,
          };
        }
      } else {
        if (env.hasCurl) {
          const command =
            "curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["bash", "-lc", command],
            platform,
          };
        }
        if (env.hasBrew) {
          return {
            cli,
            officialUrl,
            method: "brew",
            command: "brew install qwen-code",
            argv: [brewBin, "install", "qwen-code"],
            platform,
          };
        }
        if (env.hasNpm && env.hasNode) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g @qwen-code/qwen-code@latest",
            argv: [npmBin, "install", "-g", "@qwen-code/qwen-code@latest"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @qwen-code/qwen-code@latest",
            argv: [bunBin, "install", "-g", "@qwen-code/qwen-code@latest"],
            platform,
          };
        }
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "kimi": {
      if (platform === "win32") {
        if (env.hasPowershell) {
          const command = "irm https://code.kimi.com/kimi-code/install.ps1 | iex";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: [psBin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
            platform,
          };
        }
        if (env.hasNpm) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g @moonshot-ai/kimi-code",
            argv: [npmBin, "install", "-g", "@moonshot-ai/kimi-code"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @moonshot-ai/kimi-code",
            argv: [bunBin, "install", "-g", "@moonshot-ai/kimi-code"],
            platform,
          };
        }
      } else {
        if (env.hasCurl) {
          const command = "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["bash", "-lc", command],
            platform,
          };
        }
        if (env.hasNpm && env.hasNode) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command: "npm install -g @moonshot-ai/kimi-code",
            argv: [npmBin, "install", "-g", "@moonshot-ai/kimi-code"],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @moonshot-ai/kimi-code",
            argv: [bunBin, "install", "-g", "@moonshot-ai/kimi-code"],
            platform,
          };
        }
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }

    case "minimax": {
      if (platform === "win32") {
        if (env.hasPowershell) {
          const command = "irm https://filecdn.minimax.chat/public/install.ps1 | iex";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: [psBin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
            platform,
          };
        }
        if (env.hasNpm) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command:
              "npm install -g @minimax-ai/code --allow-scripts=@minimax-ai/code,better-sqlite3 --registry=https://registry.npmjs.org/",
            argv: [
              npmBin,
              "install",
              "-g",
              "@minimax-ai/code",
              "--allow-scripts=@minimax-ai/code,better-sqlite3",
              "--registry=https://registry.npmjs.org/",
            ],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @minimax-ai/code",
            argv: [bunBin, "install", "-g", "@minimax-ai/code"],
            platform,
          };
        }
      } else {
        if (env.hasCurl) {
          const command = "curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash";
          return {
            cli,
            officialUrl,
            method: "official_script",
            command,
            argv: ["bash", "-lc", command],
            platform,
          };
        }
        if (env.hasNpm && env.hasNode) {
          return {
            cli,
            officialUrl,
            method: "npm",
            command:
              "npm install -g @minimax-ai/code --allow-scripts=@minimax-ai/code,better-sqlite3 --registry=https://registry.npmjs.org/",
            argv: [
              npmBin,
              "install",
              "-g",
              "@minimax-ai/code",
              "--allow-scripts=@minimax-ai/code,better-sqlite3",
              "--registry=https://registry.npmjs.org/",
            ],
            platform,
          };
        }
        if (env.hasBun) {
          return {
            cli,
            officialUrl,
            method: "bun",
            command: "bun install -g @minimax-ai/code",
            argv: [bunBin, "install", "-g", "@minimax-ai/code"],
            platform,
          };
        }
      }
      return { cli, officialUrl, method: "manual", command: null, argv: [], platform };
    }
  }
}

export interface CliInstallCommandRequest {
  cli: CliDriverId;
  plan: CliInstallPlanDTO;
  timeoutMs: number;
  onOutput?: (tail: string) => void;
}

export interface CliInstallCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type CliInstallCommandRunner = (
  req: CliInstallCommandRequest,
) => Promise<CliInstallCommandResult>;

const DEFAULT_INSTALL_TIMEOUT_MS = 300_000; // 5 minutes
const OUTPUT_TAIL_MAX_CHARS = 360;

function trimOutputTail(raw: string): string {
  const clean = raw
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\r+/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-4)
    .join(" | ");
  if (clean.length <= OUTPUT_TAIL_MAX_CHARS) return clean;
  return clean.slice(clean.length - OUTPUT_TAIL_MAX_CHARS);
}

export async function defaultRunInstallCommand(
  req: CliInstallCommandRequest,
): Promise<CliInstallCommandResult> {
  const [exe, ...args] = req.plan.argv;
  if (!exe) {
    throw new Error(`No automatic installer available for ${req.cli} on ${req.plan.platform}`);
  }
  const resolvedExe = Bun.which(exe) ?? exe;
  const { cmd } = resolveWindowsCliExecutable(resolvedExe, args);
  const treeGuard = new Win32ProcessTreeGuard();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  try {
    const proc = Bun.spawn(cmd, {
      env: { ...process.env, ...WINDOWS_BASE_AGENT_ENV },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    treeGuard.attachPid(proc.pid);

    timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // ignore
      }
      void treeGuard.killTree().catch(() => {});
    }, req.timeoutMs);
    timer.unref?.();

    let combinedTail = "";
    let lastEmitAt = 0;
    const drainStream = async (stream: ReadableStream<Uint8Array> | number | null): Promise<string> => {
      if (!stream || typeof stream === "number") return "";
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          acc += chunk;
          if (req.onOutput) {
            combinedTail = trimOutputTail(combinedTail + "\n" + chunk);
            const now = Date.now();
            if (combinedTail && now - lastEmitAt >= 400) {
              lastEmitAt = now;
              req.onOutput(combinedTail);
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
      return acc;
    };

    const [stdout, stderr, exitCode] = await Promise.all([
      drainStream(proc.stdout),
      drainStream(proc.stderr),
      proc.exited,
    ]);
    if (!timedOut) {
      treeGuard.untrackPid(proc.pid);
    }
    if (timedOut) {
      return {
        exitCode: 124,
        stdout,
        stderr: stderr || `Install command timed out after ${req.timeoutMs}ms`,
      };
    }
    return { exitCode, stdout, stderr };
  } finally {
    if (timer) clearTimeout(timer);
    await treeGuard.killTree().catch(() => {});
  }
}

export interface CliInstallServiceOptions {
  cliRegistry: Pick<CliSupplyRegistry, "list">;
  journal?: Pick<EventJournal, "emitTransient">;
  resolvePlan?: (cli: CliDriverId) => CliInstallPlanDTO;
  runInstallCommand?: CliInstallCommandRunner;
  onPostInstall?: (cli: CliDriverId, drivers: CliSupplyItemDTO[]) => void | Promise<void>;
  timeoutMs?: number;
  now?: () => number;
}

export class CliInstallService {
  private readonly cliRegistry: Pick<CliSupplyRegistry, "list">;
  private readonly journal?: Pick<EventJournal, "emitTransient">;
  private readonly resolvePlan: (cli: CliDriverId) => CliInstallPlanDTO;
  private readonly runInstallCommand: CliInstallCommandRunner;
  private readonly onPostInstall?: CliInstallServiceOptions["onPostInstall"];
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly progressByCli = new Map<CliDriverId, CliInstallProgressDTO>();
  private readonly inFlight = new Map<
    CliDriverId,
    Promise<{ progress: CliInstallProgressDTO; driver: CliSupplyItemDTO | null; drivers: CliSupplyItemDTO[] }>
  >();

  constructor(options: CliInstallServiceOptions) {
    this.cliRegistry = options.cliRegistry;
    this.journal = options.journal;
    this.resolvePlan = options.resolvePlan ?? ((cli) => resolveCliInstallPlan(cli));
    this.runInstallCommand = options.runInstallCommand ?? defaultRunInstallCommand;
    this.onPostInstall = options.onPostInstall;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;
    this.now = options.now ?? (() => Date.now());
  }

  public getProgress(cli: CliDriverId): CliInstallProgressDTO | null {
    return this.progressByCli.get(cli) ?? null;
  }

  public async install(cli: CliDriverId): Promise<{
    progress: CliInstallProgressDTO;
    driver: CliSupplyItemDTO | null;
    drivers: CliSupplyItemDTO[];
  }> {
    const existing = this.inFlight.get(cli);
    if (existing) return existing;

    const promise = this.doInstall(cli).finally(() => {
      this.inFlight.delete(cli);
    });
    this.inFlight.set(cli, promise);
    return promise;
  }

  private emitProgress(progress: CliInstallProgressDTO): CliInstallProgressDTO {
    this.progressByCli.set(progress.cli, progress);
    this.journal?.emitTransient({
      type: "cli.installStatus",
      payload: { progress },
    });
    return progress;
  }

  private async doInstall(cli: CliDriverId): Promise<{
    progress: CliInstallProgressDTO;
    driver: CliSupplyItemDTO | null;
    drivers: CliSupplyItemDTO[];
  }> {
    const plan = this.resolvePlan(cli);
    if (plan.method === "manual" || !plan.command || plan.argv.length === 0) {
      const progress = this.emitProgress({
        cli,
        status: "error",
        method: "manual",
        command: null,
        officialUrl: plan.officialUrl,
        message: "No supported installer detected on this system",
        error: `未检测到可用安装器，请前往官网手动安装：${plan.officialUrl}`,
        updatedAt: this.now(),
      });
      const drivers = await this.cliRegistry.list(false);
      return {
        progress,
        driver: drivers.find((d) => d.id === cli) ?? null,
        drivers,
      };
    }

    this.emitProgress({
      cli,
      status: "installing",
      method: plan.method,
      command: plan.command,
      officialUrl: plan.officialUrl,
      message: `Running: ${plan.command}`,
      outputTail: null,
      error: null,
      updatedAt: this.now(),
    });

    let result: CliInstallCommandResult;
    try {
      result = await this.runInstallCommand({
        cli,
        plan,
        timeoutMs: this.timeoutMs,
        onOutput: (tail) => {
          this.emitProgress({
            cli,
            status: "installing",
            method: plan.method,
            command: plan.command,
            officialUrl: plan.officialUrl,
            message: `Installing via ${plan.method}...`,
            outputTail: tail,
            error: null,
            updatedAt: this.now(),
          });
        },
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const progress = this.emitProgress({
        cli,
        status: "error",
        method: plan.method,
        command: plan.command,
        officialUrl: plan.officialUrl,
        message: "Installation failed",
        error: errMsg,
        updatedAt: this.now(),
      });
      const drivers = await this.cliRegistry.list(false);
      return {
        progress,
        driver: drivers.find((d) => d.id === cli) ?? null,
        drivers,
      };
    }

    const tail = trimOutputTail(result.stderr || result.stdout);
    if (result.exitCode !== 0) {
      const progress = this.emitProgress({
        cli,
        status: "error",
        method: plan.method,
        command: plan.command,
        officialUrl: plan.officialUrl,
        message: `Exit code ${result.exitCode}`,
        outputTail: tail || null,
        error: tail || `Install command failed with exit code ${result.exitCode}`,
        updatedAt: this.now(),
      });
      const drivers = await this.cliRegistry.list(false);
      return {
        progress,
        driver: drivers.find((d) => d.id === cli) ?? null,
        drivers,
      };
    }

    this.emitProgress({
      cli,
      status: "probing",
      method: plan.method,
      command: plan.command,
      officialUrl: plan.officialUrl,
      message: "Installation complete, probing CLI & models...",
      outputTail: tail || null,
      error: null,
      updatedAt: this.now(),
    });

    const drivers = await this.cliRegistry.list(true);
    const driver = drivers.find((d) => d.id === cli) ?? null;

    if (!driver || !driver.installed) {
      const progress = this.emitProgress({
        cli,
        status: "error",
        method: plan.method,
        command: plan.command,
        officialUrl: plan.officialUrl,
        message: "Installed binary not detected on PATH",
        outputTail: tail || null,
        error: `安装脚本已执行，但未在 PATH 中探测到 ${cli} 可执行文件；请重试探测或检查终端 PATH。`,
        updatedAt: this.now(),
      });
      return { progress, driver, drivers };
    }

    try {
      await this.onPostInstall?.(cli, drivers);
    } catch {
      // post-install default binding is best-effort
    }

    const progress = this.emitProgress({
      cli,
      status: "installed",
      method: plan.method,
      command: plan.command,
      officialUrl: plan.officialUrl,
      message: driver.version ? `Installed (${driver.version})` : "Installed",
      outputTail: tail || null,
      error: null,
      updatedAt: this.now(),
    });

    return { progress, driver, drivers };
  }
}
