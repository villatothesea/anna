import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { client, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import {
  ANNA_DAEMON_VERSION,
  resolveCliWorkModes,
  resolveDefaultCliWorkMode,
  type CliDetectedModelDTO,
  type CliDriverId,
  type CliSupplyItemDTO,
  type CliWorkModeOptionDTO,
  type ContextWindow,
  type ThinkingLevel,
  type TransportMode,
} from "@anna/shared";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";
import { Win32ProcessTreeGuard } from "../harness/win32-job.ts";
import { CLI_OFFICIAL_URLS, resolveCliInstallPlan } from "./cli-install-service.ts";

export interface ResolvedSpawnCommand {
  cmd: string[];
  displayPath: string;
}

/**
 * Builds a `cmd.exe` argv for invoking a Windows `.cmd` / `.bat` file via `Bun.spawn`.
 *
 * Prefixing with `call` ensures the first character after `/c` is not `"`, which prevents
 * `cmd.exe /s /c` from stripping the outer quotes around spaced executable paths such as
 * `C:\Program Files\nodejs\npm.cmd` (which otherwise fails with `'C:\Program' is not recognized`).
 */
export function buildWindowsBatchSpawnArgv(executablePath: string, args: string[] = []): string[] {
  return ["cmd.exe", "/d", "/s", "/c", "call", executablePath, ...args];
}

/**
 * On macOS / Linux, `@openai/codex` installed via npm/bun often exposes a JS wrapper with
 * `#!/usr/bin/env node` that fails in Node-less environments (e.g. macOS with Bun/Homebrew only).
 * Resolves such shims directly to the bundled native Rust binary when present.
 */
export function resolveNativeUnixCodexBinary(
  executablePath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  if (platform === "win32") return null;
  const base = basename(executablePath).toLowerCase();
  if (base !== "codex") return null;

  let resolvedTarget = executablePath;
  try {
    resolvedTarget = realpathSync(executablePath);
  } catch {
    // keep original path
  }

  // Only unwrap JS/node shims; leave native Mach-O / ELF binaries untouched.
  try {
    const head = readFileSync(resolvedTarget, { encoding: "utf8" }).slice(0, 160);
    if (!head.startsWith("#!") || !/\bnode\b/i.test(head)) {
      return null;
    }
  } catch {
    return null;
  }

  const targetTriples: Array<{ pkg: string; triple: string }> =
    platform === "darwin"
      ? arch === "arm64"
        ? [
            { pkg: "codex-darwin-arm64", triple: "aarch64-apple-darwin" },
            { pkg: "codex-darwin-x64", triple: "x86_64-apple-darwin" },
          ]
        : [{ pkg: "codex-darwin-x64", triple: "x86_64-apple-darwin" }]
      : arch === "arm64"
        ? [
            { pkg: "codex-linux-arm64", triple: "aarch64-unknown-linux-musl" },
            { pkg: "codex-linux-arm64", triple: "aarch64-unknown-linux-gnu" },
          ]
        : [
            { pkg: "codex-linux-x64", triple: "x86_64-unknown-linux-musl" },
            { pkg: "codex-linux-x64", triple: "x86_64-unknown-linux-gnu" },
          ];

  const pkgDir = dirname(dirname(resolvedTarget)); // e.g. .../@openai/codex
  const scopeDir = dirname(pkgDir); // e.g. .../@openai
  const candidates: string[] = [];
  for (const { pkg, triple } of targetTriples) {
    candidates.push(
      join(pkgDir, "vendor", triple, "codex", "codex"),
      join(pkgDir, "node_modules", "@openai", pkg, "vendor", triple, "codex", "codex"),
      join(scopeDir, pkg, "vendor", triple, "codex", "codex"),
    );
  }
  for (const cand of candidates) {
    if (existsSync(cand)) {
      return cand;
    }
  }
  return null;
}

/**
 * Resolves a Windows `.cmd` / `.bat` / `.ps1` shim to the underlying `.exe` or `node <script>`
 * whenever possible, avoiding extra cmd.exe wrapper processes.
 * On macOS/Linux, unwraps Node-dependent `codex` shims directly to the native Rust binary.
 */
export function resolveWindowsCliExecutable(
  executablePath: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): ResolvedSpawnCommand {
  if (platform !== "win32") {
    const nativeCodex = resolveNativeUnixCodexBinary(executablePath, platform);
    if (nativeCodex) {
      return { cmd: [nativeCodex, ...args], displayPath: nativeCodex };
    }
    return { cmd: [executablePath, ...args], displayPath: executablePath };
  }

  const lower = executablePath.toLowerCase();
  if (lower.endsWith(".ps1")) {
    return {
      cmd: ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", executablePath, ...args],
      displayPath: executablePath,
    };
  }
  if (!lower.endsWith(".cmd") && !lower.endsWith(".bat")) {
    return { cmd: [executablePath, ...args], displayPath: executablePath };
  }

  try {
    const content = readFileSync(executablePath, "utf8");
    const dir = dirname(executablePath);

    // Match "%dp0%\path\to\binary.exe" %*
    const exeMatch = content.match(/"%(?:~)?dp0%\\([^"]+\.exe)"/i);
    if (exeMatch?.[1]) {
      const candidate = resolve(dir, exeMatch[1]);
      if (existsSync(candidate)) {
        return { cmd: [candidate, ...args], displayPath: candidate };
      }
    }

    // Match node "%dp0%\path\to\script.js" %*
    const jsMatch = content.match(/"%(?:~)?dp0%\\([^"]+\.(?:c?m?js))"/i);
    if (jsMatch?.[1]) {
      const script = resolve(dir, jsMatch[1]);
      const nodeExe = Bun.which("node") ?? "node";
      if (existsSync(script)) {
        return { cmd: [nodeExe, script, ...args], displayPath: script };
      }
    }
  } catch {
    // fallback to cmd.exe
  }

  return {
    cmd: buildWindowsBatchSpawnArgv(executablePath, args),
    displayPath: executablePath,
  };
}

async function runCliCommand(
  executablePath: string,
  args: string[],
  timeoutMs = 7000,
): Promise<{ code: number; stdout: string; stderr: string } | null> {
  const { cmd } = resolveWindowsCliExecutable(executablePath, args);
  try {
    const proc = Bun.spawn(cmd, {
      env: WINDOWS_BASE_AGENT_ENV,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    return { code, stdout, stderr };
  } catch {
    return null;
  }
}

const versionCache = new Map<string, { fetchedAt: number; version: string | null }>();
const VERSION_CACHE_TTL_MS = 5 * 60_000;

async function probeVersion(executablePath: string, forceRefresh = false): Promise<string | null> {
  if (!forceRefresh) {
    const cached = versionCache.get(executablePath);
    if (cached && Date.now() - cached.fetchedAt < VERSION_CACHE_TTL_MS) {
      return cached.version;
    }
  }
  const res = await runCliCommand(executablePath, ["--version"], 7000);
  if (!res || res.code !== 0) return null;
  const raw = (res.stdout || res.stderr).trim().split(/\r?\n/)[0]?.trim() ?? "";
  const semver = raw.match(/\d+\.\d+\.\d+(?:[-+.\w]+)?/);
  const parsed = semver ? semver[0] : raw || "installed";
  versionCache.set(executablePath, { fetchedAt: Date.now(), version: parsed });
  return parsed;
}

function getUserHomeDir(): string {
  return process.env.USERPROFILE || process.env.HOME || homedir();
}

function humanizeModelId(id: string): string {
  const leaf = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
  return leaf
    .replace(/[-_]+/g, " ")
    .replace(/\b([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function dedupeModels(list: CliDetectedModelDTO[]): CliDetectedModelDTO[] {
  const seen = new Set<string>();
  const out: CliDetectedModelDTO[] = [];
  for (const m of list) {
    const key = m.id.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...m, id: key });
  }
  return out;
}

/**
 * Probes `~/.claude/settings.json` & `~/.claude/settings.local.json` for configured model,
 * combined with real Claude Code CLI supported models.
 */
function probeClaudeModels(): { defaultModelId: string; models: CliDetectedModelDTO[] } {
  const home = getUserHomeDir();
  let configuredModel: string | null = null;
  for (const cfgPath of [
    join(home, ".claude", "settings.local.json"),
    join(home, ".claude", "settings.json"),
    join(home, ".claude-cli", "settings.local.json"),
    join(home, ".claude-cli", "settings.json"),
  ]) {
    if (!existsSync(cfgPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
      if (typeof parsed.model === "string" && parsed.model.trim()) {
        configuredModel = parsed.model.trim();
        break;
      }
    } catch {
      // ignore malformed user json
    }
  }

  const baseModels: CliDetectedModelDTO[] = [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      badge: "Latest",
      contextWindows: ["200k", "1m"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      badge: "Sonnet",
      contextWindows: ["200k", "1m"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "claude-fable-5-2",
      label: "Claude Fable 5.2",
      badge: "Fable",
      contextWindows: ["200k", "1m"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "claude-haiku-5-5",
      label: "Claude Haiku 5.5",
      badge: "Haiku",
      contextWindows: ["200k"],
      supports1M: false,
      supportsFast: true,
    },
    {
      id: "claude-opus-5",
      label: "Claude Opus 5",
      contextWindows: ["200k", "1m"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "claude-sonnet-5",
      label: "Claude Sonnet 5",
      contextWindows: ["200k", "1m"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "claude-opus-4-8",
      label: "Claude Opus 4.8",
      contextWindows: ["200k", "1m"],
      supports1M: true,
      supportsFast: true,
    },
  ];

  const models: CliDetectedModelDTO[] = [];
  if (configuredModel) {
    const matched = baseModels.find((m) => m.id === configuredModel);
    models.push(
      matched
        ? { ...matched, badge: "当前配置" }
        : {
            id: configuredModel,
            label: humanizeModelId(configuredModel),
            badge: "当前配置",
            contextWindows: ["200k", "1m"],
            supports1M: true,
            supportsFast: true,
          },
    );
  }
  models.push(...baseModels);
  const deduped = dedupeModels(models);
  return {
    defaultModelId: configuredModel ?? deduped[0]!.id,
    models: deduped,
  };
}

/**
 * Parses `~/.codex/config.toml` for `model` and `model_catalog_json` (e.g. `agent-space-models.json`),
 * extracting the real models configured on this machine.
 */
function probeCodexModels(): { defaultModelId: string; models: CliDetectedModelDTO[] } {
  const home = getUserHomeDir();
  const codexDir = join(home, ".codex");
  const configPath = join(codexDir, "config.toml");

  let configuredModel: string | null = null;
  let catalogFile: string | null = null;

  if (existsSync(configPath)) {
    try {
      const raw = readFileSync(configPath, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        // Stop scanning top-level keys once a [table] section begins
        if (trimmed.startsWith("[")) break;
        const mModel = trimmed.match(/^model\s*=\s*["']([^"']+)["']/);
        if (mModel?.[1]) configuredModel = mModel[1].trim();
        const mCat = trimmed.match(/^model_catalog_json\s*=\s*["']([^"']+)["']/);
        if (mCat?.[1]) catalogFile = mCat[1].trim();
      }
    } catch {
      // ignore read errors
    }
  }

  const catalogModels: CliDetectedModelDTO[] = [];
  if (catalogFile) {
    const resolvedCatalog = isAbsolute(catalogFile) ? catalogFile : join(codexDir, catalogFile);
    if (existsSync(resolvedCatalog)) {
      try {
        const parsed = JSON.parse(readFileSync(resolvedCatalog, "utf8")) as {
          models?: Array<Record<string, unknown>>;
        };
        if (Array.isArray(parsed.models)) {
          for (const item of parsed.models) {
            const slug = typeof item.slug === "string" ? item.slug.trim() : "";
            if (!slug) continue;
            const label =
              typeof item.display_name === "string" && item.display_name.trim()
                ? item.display_name.trim()
                : humanizeModelId(slug);
            const maxCtx =
              typeof item.max_context_window === "number"
                ? item.max_context_window
                : typeof item.context_window === "number"
                  ? item.context_window
                  : 200_000;
            const supports1M = maxCtx >= 500_000;
            const contextWindows: ContextWindow[] = supports1M ? ["200k", "1m"] : ["200k"];
            catalogModels.push({
              id: slug,
              label,
              ...(slug === configuredModel ? { badge: "当前配置" } : {}),
              contextWindows,
              contextWindowTokens: maxCtx,
              supports1M,
              supportsFast: true,
            });
          }
        }
      } catch {
        // ignore invalid catalog json
      }
    }
  }

  const ordered: CliDetectedModelDTO[] = [];
  if (configuredModel) {
    const inCatalog = catalogModels.find((m) => m.id === configuredModel);
    ordered.push(
      inCatalog
        ? { ...inCatalog, badge: "当前配置" }
        : {
            id: configuredModel,
            label: humanizeModelId(configuredModel),
            badge: "当前配置",
            contextWindows: ["200k"],
            supports1M: false,
            supportsFast: true,
          },
    );
  }
  ordered.push(...catalogModels);

  // If no custom catalog JSON is configured, expose standard Codex CLI models
  if (ordered.length === 0 || (ordered.length === 1 && catalogModels.length === 0)) {
    ordered.push(
      {
        id: "gpt-5.4",
        label: "GPT-5.4",
        contextWindows: ["200k", "1m"],
        supports1M: true,
        supportsFast: true,
      },
      {
        id: "gpt-5.3-codex",
        label: "GPT-5.3 Codex",
        contextWindows: ["200k"],
        supports1M: false,
        supportsFast: true,
      },
      {
        id: "o3",
        label: "o3",
        contextWindows: ["200k"],
        supports1M: false,
        supportsFast: false,
      },
    );
  }

  const deduped = dedupeModels(ordered);
  return {
    defaultModelId: configuredModel ?? deduped[0]!.id,
    models: deduped,
  };
}

let openCodeModelsCache: {
  fetchedAt: number;
  models: CliDetectedModelDTO[];
  defaultModelId: string | null;
} | null = null;

/**
 * Probes `opencode models` (12s timeout + 5-min cache) and `~/.config/opencode/opencode.json`
 * to list real locally configured OpenCode models.
 */
async function probeOpenCodeModels(
  executablePath: string,
  forceRefresh = false,
): Promise<{ defaultModelId: string | null; models: CliDetectedModelDTO[] }> {
  if (
    !forceRefresh &&
    openCodeModelsCache &&
    Date.now() - openCodeModelsCache.fetchedAt < 300_000 &&
    openCodeModelsCache.models.length > 0
  ) {
    return {
      defaultModelId: openCodeModelsCache.defaultModelId,
      models: openCodeModelsCache.models,
    };
  }

  const home = getUserHomeDir();
  let configuredModel: string | null = null;
  const configDefinedModels: CliDetectedModelDTO[] = [];
  const labelById = new Map<string, string>();

  for (const cfgPath of [
    join(home, ".config", "opencode", "opencode.json"),
    join(home, ".opencode", "config.json"),
  ]) {
    if (!existsSync(cfgPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
      if (typeof parsed.model === "string" && parsed.model.trim()) {
        configuredModel = parsed.model.trim();
      }
      if (parsed.provider && typeof parsed.provider === "object") {
        for (const [provKey, provVal] of Object.entries(
          parsed.provider as Record<string, unknown>,
        )) {
          if (!provVal || typeof provVal !== "object") continue;
          const pModels = (provVal as Record<string, unknown>).models;
          if (!pModels || typeof pModels !== "object") continue;
          for (const [mKey, mVal] of Object.entries(pModels as Record<string, unknown>)) {
            const fullId = mKey.includes("/") ? mKey : `${provKey}/${mKey}`;
            const mObj = mVal && typeof mVal === "object" ? (mVal as Record<string, unknown>) : {};
            const label =
              typeof mObj.name === "string" && mObj.name.trim() ? mObj.name.trim() : mKey;
            labelById.set(fullId, label);
            configDefinedModels.push({
              id: fullId,
              label,
              badge: fullId === configuredModel ? "当前配置" : provKey,
              contextWindows: ["200k"],
              supports1M: false,
              supportsFast: true,
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const res = await runCliCommand(executablePath, ["models"], 12_000);
  const discovered: CliDetectedModelDTO[] = [];

  if (res && res.code === 0 && res.stdout) {
    const clean = res.stdout.replace(/\x1b\[[0-9;]*m/g, "");
    for (const rawLine of clean.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.includes(" ") || !line.includes("/")) continue;
      const slashIdx = line.indexOf("/");
      const provider = line.slice(0, slashIdx);
      const modelLeaf = line.slice(slashIdx + 1);
      if (!provider || !modelLeaf) continue;
      discovered.push({
        id: line,
        label: labelById.get(line) ?? modelLeaf,
        badge: line === configuredModel ? "当前配置" : provider,
        contextWindows: ["200k"],
        supports1M: false,
        supportsFast: true,
      });
    }
  }

  const ordered: CliDetectedModelDTO[] = [];
  if (configuredModel) {
    const match =
      discovered.find((m) => m.id === configuredModel) ??
      configDefinedModels.find((m) => m.id === configuredModel);
    ordered.push(
      match
        ? { ...match, badge: "当前配置" }
        : {
            id: configuredModel,
            label:
              labelById.get(configuredModel) ??
              (configuredModel.includes("/")
                ? configuredModel.slice(configuredModel.indexOf("/") + 1)
                : configuredModel),
            badge: "当前配置",
            contextWindows: ["200k"],
            supports1M: false,
            supportsFast: true,
          },
    );
  }
  ordered.push(...configDefinedModels, ...discovered);

  const deduped = dedupeModels(ordered).slice(0, 48);
  const result = {
    defaultModelId: configuredModel ?? deduped[0]?.id ?? null,
    models: deduped,
  };
  if (result.models.length > 0) {
    openCodeModelsCache = { fetchedAt: Date.now(), ...result };
  }
  return result;
}

const ACP_CATALOG_CACHE_TTL_MS = 30 * 60_000;
const ACP_CATALOG_PROBE_TIMEOUT_MS = 12_000;

interface AcpCatalogCacheEntry {
  cacheKey: string;
  fetchedAt: number;
  defaultModelId: string;
  models: CliDetectedModelDTO[];
  modes?: CliWorkModeOptionDTO[];
  defaultModeId?: string | null;
  tierName?: string;
}

const acpCatalogMemoryCache = new Map<string, AcpCatalogCacheEntry>();
const antigravityTierListeners = new Set<(tierName: string) => void>();

/** Subscribe to the cached Antigravity tier changing (e.g. the ACP catalog probe finished after boot). */
export function onAntigravityTierChanged(listener: (tierName: string) => void): () => void {
  antigravityTierListeners.add(listener);
  return () => antigravityTierListeners.delete(listener);
}

function setAcpCatalogEntry(cacheKey: string, entry: AcpCatalogCacheEntry): void {
  const before = getCachedAntigravityTierName();
  acpCatalogMemoryCache.set(cacheKey, entry);
  const after = getCachedAntigravityTierName();
  if (after && after !== before) {
    for (const listener of antigravityTierListeners) {
      try {
        listener(after);
      } catch {
        // isolate subscriber errors
      }
    }
  }
}
const acpCatalogInFlight = new Map<string, Promise<AcpCatalogCacheEntry | null>>();

/**
 * Subscription tier (`_meta.antigravity.tier.name`, e.g. `Google AI Ultra`) from the most recent
 * cached ACP `session/new` catalog probe. Reads the in-memory cache only — never spawns `agy`.
 */
export function getCachedAntigravityTierName(): string | null {
  let best: AcpCatalogCacheEntry | null = null;
  for (const entry of acpCatalogMemoryCache.values()) {
    if (!entry.tierName) continue;
    if (!best || entry.fetchedAt > best.fetchedAt) best = entry;
  }
  return best?.tierName ?? null;
}

const THINKING_SUFFIX_MAP: Record<string, ThinkingLevel> = {
  none: "off",
  off: "off",
  minimal: "low",
  low: "low",
  medium: "medium",
  med: "medium",
  high: "high",
  xhigh: "extra",
  extra: "extra",
  max: "extra",
};

const THINKING_ORDER: ThinkingLevel[] = ["off", "low", "medium", "high", "extra"];

function parseThinkingToken(raw: unknown): ThinkingLevel | null {
  if (typeof raw !== "string") return null;
  return THINKING_SUFFIX_MAP[raw.trim().toLowerCase()] ?? null;
}

function parseContextTokensLabel(raw: string): number | undefined {
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM])?$/);
  if (!m?.[1]) return undefined;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const unit = (m[2] ?? "").toLowerCase();
  if (unit === "m") return Math.round(num * 1_000_000);
  if (unit === "k") return Math.round(num * 1_000);
  return Math.round(num);
}

/**
 * Splits merged ACP model identifiers such as `gemini-4-neon-high` or `claude-opus-5-5-medium`
 * into `{ baseId, thinking, baseLabel }` for unified ACP model catalog discovery.
 * Exported for unit testing.
 */
export function splitMergedAcpModelId(
  rawId: string,
  rawName?: string,
): { baseId: string; thinking: ThinkingLevel | null; baseLabel: string } {
  const id = rawId.trim();
  const suffixMatch = id.match(/^(.*)-(off|low|medium|med|high|xhigh|extra)$/i);
  if (suffixMatch?.[1] && suffixMatch[2]) {
    const baseId = suffixMatch[1];
    const thinking = THINKING_SUFFIX_MAP[suffixMatch[2].toLowerCase()] ?? null;
    const cleanedName = rawName
      ? rawName.replace(/\s*\((?:Off|Low|Medium|Med|High|XHigh|Extra)\)\s*$/i, "").trim()
      : "";
    return {
      baseId,
      thinking,
      baseLabel: cleanedName || humanizeModelId(baseId),
    };
  }
  return {
    baseId: id,
    thinking: null,
    baseLabel: rawName?.trim() || humanizeModelId(id),
  };
}

/**
 * Parses an ACP `session/new` response (`models.availableModels` + `configOptions`)
 * into deduplicated base models with aggregated `thinkingLevels` and optional context window metadata.
 * Exported for unit testing.
 */
export function parseAcpSessionCatalog(
  sessionResponse: Record<string, unknown>,
): {
  defaultModelId: string;
  models: CliDetectedModelDTO[];
  modes?: CliWorkModeOptionDTO[];
  defaultModeId?: string | null;
  tierName?: string;
} | null {
  const modelsField =
    sessionResponse.models && typeof sessionResponse.models === "object"
      ? (sessionResponse.models as Record<string, unknown>)
      : null;
  const availableModels = Array.isArray(modelsField?.availableModels)
    ? (modelsField.availableModels as Array<Record<string, unknown>>)
    : [];
  const configOptions = Array.isArray(sessionResponse.configOptions)
    ? (sessionResponse.configOptions as Array<Record<string, unknown>>)
    : [];
  const modesField =
    sessionResponse.modes && typeof sessionResponse.modes === "object"
      ? (sessionResponse.modes as Record<string, unknown>)
      : null;

  // Parse advertised session work modes from `modes.availableModes` and `configOptions[category="mode"|"id=mode"]`.
  const parsedModes: CliWorkModeOptionDTO[] = [];
  const seenModeIds = new Set<string>();
  const pushMode = (rawId: unknown, rawLabel: unknown, rawDesc?: unknown) => {
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) return;
    const key = id.toLowerCase();
    if (seenModeIds.has(key)) return;
    seenModeIds.add(key);
    const label = typeof rawLabel === "string" && rawLabel.trim() ? rawLabel.trim() : humanizeModelId(id);
    const description = typeof rawDesc === "string" && rawDesc.trim() ? rawDesc.trim() : undefined;
    parsedModes.push({ id, label, ...(description ? { description } : {}) });
  };
  if (Array.isArray(modesField?.availableModes)) {
    for (const m of modesField.availableModes as Array<Record<string, unknown>>) {
      pushMode(m?.id ?? m?.modeId, m?.name ?? m?.label, m?.description);
    }
  }
  const modeConfigOpt = configOptions.find(
    (opt) => (opt.category === "mode" || opt.id === "mode") && opt.type !== "boolean",
  );
  if (modeConfigOpt && Array.isArray(modeConfigOpt.options)) {
    for (const item of modeConfigOpt.options as Array<Record<string, unknown>>) {
      if (Array.isArray(item?.options)) {
        for (const sub of item.options as Array<Record<string, unknown>>) {
          pushMode(sub?.value ?? sub?.id, sub?.name ?? sub?.label, sub?.description);
        }
      } else {
        pushMode(item?.value ?? item?.id, item?.name ?? item?.label, item?.description);
      }
    }
  }
  const rawCurrentMode =
    (typeof modesField?.currentModeId === "string" && modesField.currentModeId.trim()) ||
    (typeof modeConfigOpt?.currentValue === "string" && modeConfigOpt.currentValue.trim()) ||
    null;

  const metaObj =
    sessionResponse._meta && typeof sessionResponse._meta === "object"
      ? (sessionResponse._meta as Record<string, unknown>)
      : null;
  const agyMeta =
    metaObj?.antigravity && typeof metaObj.antigravity === "object"
      ? (metaObj.antigravity as Record<string, unknown>)
      : null;
  const tierObj =
    agyMeta?.tier && typeof agyMeta.tier === "object"
      ? (agyMeta.tier as Record<string, unknown>)
      : null;
  const tierName = typeof tierObj?.name === "string" && tierObj.name.trim() ? tierObj.name.trim() : undefined;

  // Session-wide `thought_level` config option (e.g. Grok `reasoning_effort`, OMP `thinking`).
  const sessionThoughtLevels = new Set<ThinkingLevel>();
  const thoughtOpt = configOptions.find(
    (opt) => opt.category === "thought_level" || opt.id === "thought_level" || opt.id === "reasoning_effort" || opt.id === "thinking",
  );
  if (thoughtOpt && Array.isArray(thoughtOpt.options)) {
    for (const opt of thoughtOpt.options as Array<Record<string, unknown>>) {
      const parsedLvl = parseThinkingToken(opt?.value) ?? parseThinkingToken(opt?.id);
      if (parsedLvl) sessionThoughtLevels.add(parsedLvl);
    }
  }

  const byBaseId = new Map<
    string,
    {
      label: string;
      levels: Set<ThinkingLevel>;
      order: number;
      contextWindowTokens?: number;
      supports1M: boolean;
      badge?: string;
    }
  >();
  let orderCounter = 0;

  // 1. Parse `models.availableModels` (e.g. `agy` merged ids or `grok` rich `_meta`)
  for (const item of availableModels) {
    const rawId = typeof item.modelId === "string" ? item.modelId.trim() : "";
    if (!rawId) continue;
    const rawName = typeof item.name === "string" ? item.name.trim() : undefined;
    const { baseId, thinking, baseLabel } = splitMergedAcpModelId(rawId, rawName);

    const itemMeta =
      item._meta && typeof item._meta === "object"
        ? (item._meta as Record<string, unknown>)
        : null;
    let ctxTokens: number | undefined;
    if (Array.isArray(itemMeta?.contextWindows)) {
      const nums = (itemMeta.contextWindows as unknown[]).filter(
        (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0,
      );
      if (nums.length > 0) ctxTokens = Math.max(...nums);
    }
    if (
      ctxTokens === undefined &&
      typeof itemMeta?.totalContextTokens === "number" &&
      Number.isFinite(itemMeta.totalContextTokens) &&
      itemMeta.totalContextTokens > 0
    ) {
      ctxTokens = itemMeta.totalContextTokens;
    }

    let entry = byBaseId.get(baseId);
    if (!entry) {
      entry = {
        label: baseLabel,
        levels: new Set<ThinkingLevel>(),
        order: orderCounter++,
        ...(ctxTokens !== undefined ? { contextWindowTokens: ctxTokens } : {}),
        supports1M: ctxTokens !== undefined ? ctxTokens >= 500_000 : true,
      };
      byBaseId.set(baseId, entry);
    } else if (ctxTokens !== undefined && (!entry.contextWindowTokens || ctxTokens > entry.contextWindowTokens)) {
      entry.contextWindowTokens = ctxTokens;
      entry.supports1M = ctxTokens >= 500_000;
    }
    if (thinking) {
      entry.levels.add(thinking);
    }
    if (Array.isArray(itemMeta?.reasoningEfforts)) {
      for (const eff of itemMeta.reasoningEfforts as Array<unknown>) {
        const effObj = eff && typeof eff === "object" ? (eff as Record<string, unknown>) : null;
        const lvl =
          typeof eff === "string"
            ? parseThinkingToken(eff)
            : (parseThinkingToken(effObj?.value) ?? parseThinkingToken(effObj?.id));
        if (lvl) entry.levels.add(lvl);
      }
    }
  }

  // 2. Also incorporate `configOptions` category="model" (e.g. Devin, Oh My Pi, etc.)
  const modelOpt = configOptions.find(
    (opt) => opt.id === "model" || opt.category === "model",
  );
  const rawModelOptions: Array<Record<string, unknown>> = [];
  if (modelOpt && Array.isArray(modelOpt.options)) {
    for (const item of modelOpt.options as Array<Record<string, unknown>>) {
      if (Array.isArray(item?.options)) {
        for (const sub of item.options as Array<Record<string, unknown>>) {
          rawModelOptions.push(sub);
        }
      } else {
        rawModelOptions.push(item);
      }
    }
  }
  for (const opt of rawModelOptions) {
    const val = typeof opt.value === "string" ? opt.value.trim() : "";
    if (!val) continue;
    const label = typeof opt.name === "string" && opt.name.trim() ? opt.name.trim() : humanizeModelId(val);
    const providerBadge = val.includes("/") ? val.slice(0, val.indexOf("/")) : undefined;
    if (!byBaseId.has(val)) {
      byBaseId.set(val, {
        label,
        levels: new Set<ThinkingLevel>(),
        order: orderCounter++,
        supports1M: /\b1m\b/i.test(label) || availableModels.length > 0,
        ...(providerBadge ? { badge: providerBadge } : {}),
      });
    }
  }

  if (byBaseId.size === 0) return null;

  const rawCurrent =
    (typeof modelsField?.currentModelId === "string" && modelsField.currentModelId.trim()) ||
    (typeof modelOpt?.currentValue === "string" && modelOpt.currentValue.trim()) ||
    "";
  const defaultBaseId = rawCurrent
    ? byBaseId.has(rawCurrent)
      ? rawCurrent
      : splitMergedAcpModelId(rawCurrent).baseId
    : "";

  const sorted = Array.from(byBaseId.entries())
    .sort((a, b) => {
      // Surface the active default model first when a catalog has many entries (e.g. OMP 100+ models).
      if (byBaseId.size > 20) {
        if (a[0] === defaultBaseId && b[0] !== defaultBaseId) return -1;
        if (b[0] === defaultBaseId && a[0] !== defaultBaseId) return 1;
      }
      return a[1].order - b[1].order;
    })
    .slice(0, 200)
    .map(([id, info]): CliDetectedModelDTO => {
      const effectiveLevels = info.levels.size > 0 ? info.levels : sessionThoughtLevels;
      const thinkingLevels =
        effectiveLevels.size > 0
          ? THINKING_ORDER.filter((lvl) => effectiveLevels.has(lvl))
          : undefined;
      const contextWindows: ContextWindow[] = info.supports1M ? ["200k", "1m"] : ["200k"];
      const badge = id === defaultBaseId ? "Default" : info.badge;
      return {
        id,
        label: info.label,
        ...(badge ? { badge } : {}),
        contextWindows,
        ...(info.contextWindowTokens ? { contextWindowTokens: info.contextWindowTokens } : {}),
        ...(thinkingLevels ? { thinkingLevels } : {}),
        supports1M: info.supports1M,
        supportsFast: true,
      };
    });

  return {
    defaultModelId: sorted.some((m) => m.id === defaultBaseId)
      ? defaultBaseId
      : sorted[0]!.id,
    models: sorted,
    ...(parsedModes.length > 0 ? { modes: parsedModes } : {}),
    ...(rawCurrentMode ? { defaultModeId: rawCurrentMode } : {}),
    ...(tierName ? { tierName } : {}),
  };
}

export function computeAcpCatalogCacheKey(
  executablePath: string,
  args: string[],
  env: Record<string, string | undefined>,
): string {
  const relevantEnv: Record<string, string> = {};
  for (const key of [
    "USERPROFILE",
    "HOME",
    "AGY_HOME",
    "ANTIGRAVITY_HOME",
    "OMP_PROFILE",
    "PI_CODING_AGENT_DIR",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
  ]) {
    if (env[key]) relevantEnv[key] = env[key]!;
  }
  // Track presence (never raw value) of API key env vars so setting/clearing a key invalidates catalog cache cleanly.
  for (const key of [
    "XAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "DEVIN_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "DASHSCOPE_API_KEY",
    "MOONSHOT_API_KEY",
    "MINIMAX_API_KEY",
  ]) {
    if (env[key]?.trim()) relevantEnv[`HAS_${key}`] = "1";
  }
  return createHash("sha256")
    .update(JSON.stringify({ executablePath, args, env: relevantEnv }))
    .digest("hex");
}

function readPersistedAcpCatalogCache(
  cacheFilePath: string | null,
  cacheKey: string,
): AcpCatalogCacheEntry | null {
  if (!cacheFilePath || !existsSync(cacheFilePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(cacheFilePath, "utf8")) as Record<string, AcpCatalogCacheEntry>;
    const entry = raw[cacheKey];
    if (
      entry &&
      typeof entry.fetchedAt === "number" &&
      Array.isArray(entry.models) &&
      entry.models.length > 0 &&
      Date.now() - entry.fetchedAt < ACP_CATALOG_CACHE_TTL_MS
    ) {
      return entry;
    }
  } catch {
    // ignore corrupt cache file
  }
  return null;
}

function writePersistedAcpCatalogCache(
  cacheFilePath: string | null,
  entry: AcpCatalogCacheEntry,
): void {
  if (!cacheFilePath) return;
  try {
    mkdirSync(dirname(cacheFilePath), { recursive: true });
    let existing: Record<string, AcpCatalogCacheEntry> = {};
    if (existsSync(cacheFilePath)) {
      try {
        existing = JSON.parse(readFileSync(cacheFilePath, "utf8")) as Record<string, AcpCatalogCacheEntry>;
      } catch {
        existing = {};
      }
    }
    existing[entry.cacheKey] = entry;
    writeFileSync(cacheFilePath, JSON.stringify(existing, null, 2), "utf8");
  } catch {
    // ignore cache write failure
  }
}

interface AcpDiscoveryOutcome {
  entry: AcpCatalogCacheEntry | null;
  sessionCreated: boolean;
}

async function discoverAcpCatalogDetailed(
  executablePath: string,
  acpArgs: string[],
  forceRefresh: boolean,
  cacheFilePath: string | null,
): Promise<AcpDiscoveryOutcome> {
  const env = { ...process.env, ...WINDOWS_BASE_AGENT_ENV };
  const cacheKey = computeAcpCatalogCacheKey(executablePath, acpArgs, env);

  if (!forceRefresh) {
    const mem = acpCatalogMemoryCache.get(cacheKey);
    if (mem && Date.now() - mem.fetchedAt < ACP_CATALOG_CACHE_TTL_MS) {
      return { entry: mem, sessionCreated: true };
    }
    const disk = readPersistedAcpCatalogCache(cacheFilePath, cacheKey);
    if (disk) {
      setAcpCatalogEntry(cacheKey, disk);
      return { entry: disk, sessionCreated: true };
    }
  }

  const pending = acpCatalogInFlight.get(cacheKey);
  if (pending) {
    const entry = await pending;
    return { entry, sessionCreated: Boolean(entry) };
  }

  let sessionCreated = false;
  const probePromise = (async (): Promise<AcpCatalogCacheEntry | null> => {
    const { cmd } = resolveWindowsCliExecutable(executablePath, acpArgs);
    const treeGuard = new Win32ProcessTreeGuard();
    let proc: ReturnType<typeof Bun.spawn> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    try {
      proc = Bun.spawn(cmd, {
        cwd: tmpdir(),
        env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      treeGuard.attachPid(proc.pid);

      const stdinSink = proc.stdin;
      const stdoutStream = proc.stdout;
      if (!stdinSink || typeof stdinSink === "number" || !stdoutStream || typeof stdoutStream === "number") {
        return null;
      }

      // Drain stderr concurrently so the child never blocks on a full stderr pipe.
      if (proc.stderr && typeof proc.stderr !== "number") {
        void new Response(proc.stderr).text().catch(() => {});
      }

      let procExited = false;
      void proc.exited.then(() => {
        procExited = true;
      }).catch(() => {
        procExited = true;
      });

      const safeEndStdin = () => {
        try {
          void Promise.resolve(stdinSink.end()).catch(() => {});
        } catch {
          // ignore broken pipe on close
        }
      };

      const writable = new WritableStream<Uint8Array>({
        async write(chunk) {
          if (procExited) {
            throw new Error("ACP catalog probe closed: process already exited");
          }
          try {
            await Promise.resolve(stdinSink.write(chunk));
            await Promise.resolve(stdinSink.flush());
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            throw new Error(`ACP catalog probe stdin write failed (${detail})`);
          }
        },
        close() {
          safeEndStdin();
        },
        abort() {
          safeEndStdin();
        },
      });

      const stream = ndJsonStream(writable, stdoutStream);
      const acpClient = client();

      type ParsedAcpCatalog = {
        defaultModelId: string;
        models: CliDetectedModelDTO[];
        modes?: CliWorkModeOptionDTO[];
        defaultModeId?: string | null;
        tierName?: string;
      };

      const handshake: Promise<ParsedAcpCatalog | null> = (async () => {
        let parsedCatalog: ParsedAcpCatalog | null = null;
        await acpClient.connectWith(stream, async (agent) => {
          await agent.request("initialize", {
            protocolVersion: PROTOCOL_VERSION,
            clientInfo: { name: "annad-catalog-probe", version: ANNA_DAEMON_VERSION },
            clientCapabilities: {},
          });
          const sessRes = (await agent.request("session/new", {
            cwd: tmpdir(),
            mcpServers: [],
          })) as unknown as Record<string, unknown>;
          sessionCreated = true;
          parsedCatalog = parseAcpSessionCatalog(sessRes);
        });
        return parsedCatalog as ParsedAcpCatalog | null;
      })();
      // Prevent unhandledRejection (e.g. EPIPE: broken pipe, write) if timeoutPromise wins and kills proc.
      const safeHandshake = handshake.catch(() => null);

      const timeoutPromise = new Promise<null>((resolveTimeout) => {
        timer = setTimeout(() => {
          safeEndStdin();
          try {
            proc?.kill();
          } catch {
            // ignore
          }
          resolveTimeout(null);
        }, ACP_CATALOG_PROBE_TIMEOUT_MS);
      });

      const catalog = await Promise.race([safeHandshake, timeoutPromise]);
      if (timer) clearTimeout(timer);

      if (catalog && catalog.models.length > 0) {
        const entry: AcpCatalogCacheEntry = {
          cacheKey,
          fetchedAt: Date.now(),
          defaultModelId: catalog.defaultModelId,
          models: catalog.models,
          ...(catalog.modes && catalog.modes.length > 0 ? { modes: catalog.modes } : {}),
          ...(catalog.defaultModeId ? { defaultModeId: catalog.defaultModeId } : {}),
          ...(catalog.tierName ? { tierName: catalog.tierName } : {}),
        };
        setAcpCatalogEntry(cacheKey, entry);
        writePersistedAcpCatalogCache(cacheFilePath, entry);
        return entry;
      }
      return null;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
      try {
        proc?.kill();
      } catch {
        // ignore
      }
      await treeGuard.killTree().catch(() => {});
      acpCatalogInFlight.delete(cacheKey);
    }
  })();

  acpCatalogInFlight.set(cacheKey, probePromise);
  const entry = await probePromise;
  return { entry, sessionCreated };
}

async function discoverAntigravityAcpCatalog(
  executablePath: string,
  forceRefresh: boolean,
  cacheFilePath: string | null,
): Promise<AcpCatalogCacheEntry | null> {
  const { entry } = await discoverAcpCatalogDetailed(executablePath, ["acp"], forceRefresh, cacheFilePath);
  return entry;
}

/**
 * Parses `pi --list-models` tabular stdout:
 *   provider      model                         context  max-out  thinking  images
 *   AG.20         gpt-6-astra                   1.1M     128K     yes       yes
 * Returns zero hardcoded fallback models; unconfigured Pi returns empty list.
 * Exported for unit testing.
 */
export function parsePiListModelsOutput(
  stdout: string,
  configuredDefault?: { provider?: string | null; model?: string | null },
): { defaultModelId: string | null; models: CliDetectedModelDTO[] } {
  const clean = stdout.replace(/\x1b\[[0-9;]*m/g, "");
  const lines = clean.split(/\r?\n/);
  const discovered: CliDetectedModelDTO[] = [];

  const defProv = configuredDefault?.provider?.trim() || "";
  const defModel = configuredDefault?.model?.trim() || "";
  const exactDefaultId = defProv && defModel ? `${defProv}/${defModel}` : defModel;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Skip table header line: `provider  model  context  max-out  thinking  images`
    if (/^provider\s+model\b/i.test(line)) continue;
    if (/^[-=]+$/.test(line)) continue;
    const cols = line.split(/\s{2,}|\t+/).map((c) => c.trim()).filter(Boolean);
    if (cols.length < 2) continue;
    const provider = cols[0]!;
    const model = cols[1]!;
    if (!provider || !model || /\s/.test(provider) || /\s/.test(model)) continue;

    const fullId = model.includes("/") ? `${provider}/${model}` : `${provider}/${model}`;
    const ctxTokens = cols[2] ? parseContextTokensLabel(cols[2]) : undefined;
    const thinkingFlag = (cols[4] ?? "").toLowerCase();
    const supportsThinking = thinkingFlag === "yes" || thinkingFlag === "true";
    const supports1M = ctxTokens !== undefined ? ctxTokens >= 500_000 : false;
    const isDefault =
      (exactDefaultId && fullId === exactDefaultId) ||
      (!defProv && defModel && model === defModel);

    discovered.push({
      id: fullId,
      label: model,
      badge: isDefault ? "当前配置" : provider,
      contextWindows: supports1M ? ["200k", "1m"] : ["200k"],
      ...(ctxTokens ? { contextWindowTokens: ctxTokens } : {}),
      ...(supportsThinking ? { thinkingLevels: ["off", "low", "medium", "high", "extra"] } : {}),
      supports1M,
      supportsFast: true,
    });
  }

  const deduped = dedupeModels(discovered);
  if (deduped.length === 0) {
    return { defaultModelId: null, models: [] };
  }

  // Place configured default model first if present in discovered real models.
  const defaultIdx = deduped.findIndex(
    (m) =>
      (exactDefaultId && m.id === exactDefaultId) ||
      (defModel && (m.id === defModel || m.label === defModel)),
  );
  if (defaultIdx > 0) {
    const [picked] = deduped.splice(defaultIdx, 1);
    deduped.unshift({ ...picked!, badge: "当前配置" });
  }
  return {
    defaultModelId: deduped[0]!.id,
    models: deduped.slice(0, 120),
  };
}

/**
 * Parses `gemini --list-models` stdout (used ONLY after `gemini --acp` `session/new` succeeds,
 * proving the user is authenticated, when `session/new` omits an inline model catalog).
 * Exported for unit testing.
 */
export function parseGeminiListModelsOutput(
  stdout: string,
): { defaultModelId: string | null; models: CliDetectedModelDTO[] } {
  const clean = stdout.replace(/\x1b\[[0-9;]*m/g, "");
  const lines = clean.split(/\r?\n/);
  const models: CliDetectedModelDTO[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // Matches top-level entries such as `auto (Auto)` or `gemini-2.5-pro (gemini-2.5-pro)`
    const m = line.match(/^([a-zA-Z0-9._:/-]+)\s+\(([^)]+)\)\s*$/);
    if (!m?.[1] || !m[2]) continue;
    const id = m[1].trim();
    const label = m[2].trim();
    let ctxTokens: number | undefined;
    for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
      const next = lines[j]!;
      if (/^[a-zA-Z0-9._:/-]+\s+\([^)]+\)\s*$/.test(next)) break;
      const cm = next.match(/Context limit:\s*([\d,]+)\s*input tokens/i);
      if (cm?.[1]) {
        const parsed = Number(cm[1].replace(/,/g, ""));
        if (Number.isFinite(parsed) && parsed > 0) ctxTokens = parsed;
      }
    }
    const supports1M = ctxTokens !== undefined ? ctxTokens >= 500_000 : false;
    models.push({
      id,
      label: label === id ? humanizeModelId(id) : label,
      ...(id === "auto" ? { badge: "Default" } : {}),
      contextWindows: supports1M ? ["200k", "1m"] : ["200k"],
      ...(ctxTokens ? { contextWindowTokens: ctxTokens } : {}),
      supports1M,
      supportsFast: true,
    });
  }

  const deduped = dedupeModels(models);
  return {
    defaultModelId: deduped[0]?.id ?? null,
    models: deduped,
  };
}

let piModelsCache: {
  fetchedAt: number;
  models: CliDetectedModelDTO[];
  defaultModelId: string | null;
} | null = null;

async function probePiModels(
  executablePath: string,
  forceRefresh = false,
): Promise<{ defaultModelId: string | null; models: CliDetectedModelDTO[] }> {
  if (
    !forceRefresh &&
    piModelsCache &&
    Date.now() - piModelsCache.fetchedAt < 300_000 &&
    piModelsCache.models.length > 0
  ) {
    return {
      defaultModelId: piModelsCache.defaultModelId,
      models: piModelsCache.models,
    };
  }

  const home = getUserHomeDir();
  const piAgentDir = process.env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
  let defaultProvider: string | null = null;
  let defaultModel: string | null = null;
  const settingsPath = join(piAgentDir, "settings.json");
  if (existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
      if (typeof parsed.defaultProvider === "string" && parsed.defaultProvider.trim()) {
        defaultProvider = parsed.defaultProvider.trim();
      }
      if (typeof parsed.defaultModel === "string" && parsed.defaultModel.trim()) {
        defaultModel = parsed.defaultModel.trim();
      }
    } catch {
      // ignore malformed settings.json
    }
  }

  const res = await runCliCommand(executablePath, ["--list-models"], 10_000);
  if (!res || res.code !== 0 || !res.stdout.trim()) {
    return { defaultModelId: null, models: [] };
  }

  const parsed = parsePiListModelsOutput(res.stdout, {
    provider: defaultProvider,
    model: defaultModel,
  });
  if (parsed.models.length > 0) {
    piModelsCache = { fetchedAt: Date.now(), ...parsed };
  }
  return parsed;
}

/**
 * Probes any native ACP CLI (Grok / Devin / MiniMax / OMP / Gemini / Qwen / Kimi) with strict
 * zero-hardcoded-preset guarantee: unauthenticated or unavailable CLIs return empty models.
 */
async function probeNativeAcpCliModels(
  id: Extract<CliDriverId, "devin" | "gemini" | "grok" | "kimi" | "minimax" | "omp" | "qwen">,
  executablePath: string,
  acpArgs: string[],
  forceRefresh: boolean,
  cacheFilePath: string | null,
): Promise<{
  defaultModelId: string | null;
  models: CliDetectedModelDTO[];
  probedModes?: CliWorkModeOptionDTO[];
  probedDefaultModeId?: string | null;
}> {
  // Auth guard for CLIs whose ACP `session/new` may still return static model names before sign-in.
  if (id === "grok" && !process.env.XAI_API_KEY?.trim()) {
    const authRes = await runCliCommand(executablePath, ["models"], 6_000);
    const combined = `${authRes?.stdout ?? ""}\n${authRes?.stderr ?? ""}`.toLowerCase();
    if (!authRes || combined.includes("not authenticated") || combined.includes("not logged in")) {
      return { defaultModelId: null, models: [] };
    }
  }
  if (id === "devin" && !process.env.DEVIN_API_KEY?.trim()) {
    const authRes = await runCliCommand(executablePath, ["auth", "status"], 6_000);
    const combined = `${authRes?.stdout ?? ""}\n${authRes?.stderr ?? ""}`.toLowerCase();
    if (
      !authRes ||
      authRes.code !== 0 ||
      combined.includes("not logged in") ||
      combined.includes("logged out") ||
      combined.includes("not authenticated")
    ) {
      return { defaultModelId: null, models: [] };
    }
  }

  const { entry, sessionCreated } = await discoverAcpCatalogDetailed(
    executablePath,
    acpArgs,
    forceRefresh,
    cacheFilePath,
  );
  if (entry && entry.models.length > 0) {
    return {
      defaultModelId: entry.defaultModelId,
      models: entry.models,
      ...(entry.modes ? { probedModes: entry.modes } : {}),
      ...(entry.defaultModeId ? { probedDefaultModeId: entry.defaultModeId } : {}),
    };
  }

  // Only when `gemini --acp` succeeded `session/new` (proving authenticated), fall back to `gemini --list-models`
  // if `session/new` did not include inline `models`/`configOptions`.
  if (id === "gemini" && sessionCreated) {
    const listRes = await runCliCommand(executablePath, ["--list-models"], 8_000);
    if (listRes && listRes.code === 0 && listRes.stdout.trim()) {
      const parsed = parseGeminiListModelsOutput(listRes.stdout);
      if (parsed.models.length > 0) {
        return parsed;
      }
    }
  }

  // Honest empty state when unauthenticated or no models advertised.
  return { defaultModelId: null, models: [] };
}

/**
 * Probes Antigravity (`agy` / `antigravity`) via shared SHA-256 cached ACP Catalog Discovery
 * (`initialize` -> `session/new` -> `models.availableModels`), gracefully falling back to
 * local settings + latest baseline models when ACP probe is unavailable or times out.
 */
async function probeAntigravityModels(
  executablePath: string,
  forceRefresh: boolean,
  cacheFilePath: string | null,
): Promise<{
  defaultModelId: string;
  models: CliDetectedModelDTO[];
  probedModes?: CliWorkModeOptionDTO[];
  probedDefaultModeId?: string | null;
}> {
  const discovered = await discoverAntigravityAcpCatalog(
    executablePath,
    forceRefresh,
    cacheFilePath,
  );
  if (discovered && discovered.models.length > 0) {
    return {
      defaultModelId: discovered.defaultModelId,
      models: discovered.models,
      ...(discovered.modes ? { probedModes: discovered.modes } : {}),
      ...(discovered.defaultModeId ? { probedDefaultModeId: discovered.defaultModeId } : {}),
    };
  }

  const home = getUserHomeDir();
  let configuredModel: string | null = null;
  for (const cfgPath of [
    join(home, ".gemini", "antigravity-cli", "settings.json"),
    join(home, ".gemini", "settings.json"),
  ]) {
    if (!existsSync(cfgPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
      if (typeof parsed.model === "string" && parsed.model.trim()) {
        configuredModel = parsed.model.trim();
        break;
      }
    } catch {
      // ignore
    }
  }

  const baseModels: CliDetectedModelDTO[] = [
    {
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      badge: "Default",
      contextWindows: ["200k", "1m"],
      thinkingLevels: ["low", "medium", "high", "extra"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      badge: "Carbon",
      contextWindows: ["200k", "1m"],
      thinkingLevels: ["low", "medium", "high"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      badge: "Fast",
      contextWindows: ["200k", "1m"],
      thinkingLevels: ["low", "medium", "high", "extra"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "gemini-helium",
      label: "Gemini Helium",
      badge: "Helium",
      contextWindows: ["200k", "1m"],
      thinkingLevels: ["low", "medium", "high", "extra"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      contextWindows: ["200k", "1m"],
      thinkingLevels: ["low", "medium", "high"],
      supports1M: true,
      supportsFast: true,
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      contextWindows: ["200k", "1m"],
      thinkingLevels: ["low", "medium", "high"],
      supports1M: true,
      supportsFast: true,
    },
  ];

  const ordered: CliDetectedModelDTO[] = [];
  if (configuredModel) {
    const matched = baseModels.find((m) => m.id === configuredModel);
    ordered.push(
      matched
        ? { ...matched, badge: "当前配置" }
        : {
            id: configuredModel,
            label: humanizeModelId(configuredModel),
            badge: "当前配置",
            contextWindows: ["200k", "1m"],
            supports1M: true,
            supportsFast: true,
          },
    );
  }
  ordered.push(...baseModels);
  const deduped = dedupeModels(ordered);
  return {
    defaultModelId: configuredModel ?? deduped[0]!.id,
    models: deduped,
  };
}

interface DriverSpec {
  id: CliDriverId;
  displayName: string;
  tier: "primary" | "optional";
  binaries: string[];
  acpBinary?: string;
  acpArgs?: string[];
  nativeAcp: boolean;
  supportsStreamJson?: boolean;
  supportsNativeFork: boolean;
  installHint: string;
}

// Primary CLIs first (`claude`, `antigravity`) for backward-compat with `cli.list` consumers,
// followed by optional CLIs in alphabetical order (Desktop UI sorts A–Z via `sortCliProvidersAlpha`).
const DRIVER_SPECS: DriverSpec[] = [
  {
    id: "claude",
    displayName: "Claude Code",
    tier: "primary",
    binaries: ["claude"],
    acpBinary: "claude-agent-acp",
    nativeAcp: false,
    supportsStreamJson: true,
    supportsNativeFork: true,
    installHint: "Install Claude Code CLI and run `claude auth login`.",
  },
  {
    id: "antigravity",
    displayName: "Antigravity (agy)",
    tier: "primary",
    binaries: ["agy", "antigravity"],
    acpArgs: ["acp"],
    nativeAcp: true,
    supportsStreamJson: true,
    supportsNativeFork: false,
    installHint: "Install Antigravity CLI (`agy` / `antigravity`) and ensure it is on PATH.",
  },
  {
    id: "codex",
    displayName: "Codex CLI",
    tier: "optional",
    binaries: ["codex"],
    acpBinary: "codex-acp",
    nativeAcp: false,
    supportsStreamJson: true,
    supportsNativeFork: true,
    installHint: "Install OpenAI Codex CLI and sign in via `codex login`.",
  },
  {
    id: "devin",
    displayName: "Devin CLI",
    tier: "optional",
    binaries: ["devin"],
    acpArgs: ["acp"],
    nativeAcp: true,
    supportsStreamJson: false,
    supportsNativeFork: false,
    installHint: "Install Devin CLI and sign in via `devin auth login`.",
  },
  {
    id: "gemini",
    displayName: "Gemini CLI",
    tier: "optional",
    binaries: ["gemini"],
    acpArgs: ["--acp"],
    nativeAcp: true,
    supportsStreamJson: false,
    supportsNativeFork: false,
    installHint: "Install Gemini CLI (`npm i -g @google/gemini-cli`) and authenticate via `gemini` or `GEMINI_API_KEY`.",
  },
  {
    id: "grok",
    displayName: "Grok Build",
    tier: "optional",
    binaries: ["grok"],
    acpArgs: ["agent", "stdio"],
    nativeAcp: true,
    supportsStreamJson: false,
    supportsNativeFork: false,
    installHint: "Install Grok Build CLI and sign in via `grok login` or set `XAI_API_KEY`.",
  },
  {
    id: "kimi",
    displayName: "Kimi Code",
    tier: "optional",
    binaries: ["kimi"],
    acpArgs: ["acp"],
    nativeAcp: true,
    supportsStreamJson: false,
    supportsNativeFork: false,
    installHint: "Install Kimi Code CLI and sign in via `/login` inside `kimi`.",
  },
  {
    id: "minimax",
    displayName: "MiniMax Code",
    tier: "optional",
    binaries: ["mcode"],
    acpArgs: ["acp"],
    nativeAcp: true,
    supportsStreamJson: false,
    supportsNativeFork: false,
    installHint: "Install MiniMax Code CLI (`mcode`) and sign in via `mcode login`.",
  },
  {
    id: "omp",
    displayName: "Oh My Pi",
    tier: "optional",
    binaries: ["omp"],
    acpArgs: ["acp"],
    nativeAcp: true,
    supportsStreamJson: false,
    supportsNativeFork: false,
    installHint: "Install Oh My Pi (`omp`) and sign in via `/login` inside `omp`.",
  },
  {
    id: "opencode",
    displayName: "OpenCode",
    tier: "optional",
    binaries: ["opencode"],
    acpArgs: ["acp"],
    nativeAcp: true,
    supportsStreamJson: true,
    supportsNativeFork: true,
    installHint: "Install OpenCode via `npm i -g opencode-ai`.",
  },
  {
    id: "pi",
    displayName: "Pi",
    tier: "optional",
    binaries: ["pi"],
    nativeAcp: false,
    supportsStreamJson: true,
    supportsNativeFork: true,
    installHint: "Install Pi (`@earendil-works/pi-coding-agent`) and configure providers via `pi auth login`.",
  },
  {
    id: "qwen",
    displayName: "Qwen Code",
    tier: "optional",
    binaries: ["qwen"],
    acpArgs: ["--acp"],
    nativeAcp: true,
    supportsStreamJson: false,
    supportsNativeFork: false,
    installHint: "Install Qwen Code (`npm i -g @qwen-code/qwen-code@latest`) and sign in via `/auth` inside `qwen`.",
  },
];

const DRIVER_SPEC_BY_ID = new Map<CliDriverId, DriverSpec>(DRIVER_SPECS.map((s) => [s.id, s]));

/**
 * Finds an installed CLI executable on PATH or in standard per-user install locations
 * (so freshly installed CLIs via official scripts are discovered immediately without restarting annad).
 */
export function findCliExecutableOnSystem(
  binaries: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string | null {
  for (const bin of binaries) {
    const found = Bun.which(bin);
    if (found) {
      if (platform !== "win32") {
        const nativeCodex = resolveNativeUnixCodexBinary(found, platform);
        if (nativeCodex) return nativeCodex;
      }
      return found;
    }
  }
  const home = getUserHomeDir();
  const extraDirs =
    platform === "win32"
      ? [
          join(home, ".local", "bin"),
          join(home, ".bun", "bin"),
          join(home, ".claude", "local"),
          join(home, ".opencode", "bin"),
          join(home, ".grok", "bin"),
          join(home, ".kimi", "bin"),
          join(home, ".minimax", "bin"),
          join(home, ".pi", "bin"),
          ...(process.env.APPDATA ? [join(process.env.APPDATA, "npm")] : []),
          ...(process.env.LOCALAPPDATA
            ? [
                join(process.env.LOCALAPPDATA, "Programs", "claude"),
                join(process.env.LOCALAPPDATA, "Programs", "antigravity"),
                join(process.env.LOCALAPPDATA, "devin", "cli", "bin"),
                join(process.env.LOCALAPPDATA, "minimax", "bin"),
                join(process.env.LOCALAPPDATA, "omp"),
              ]
            : []),
        ]
      : [
          join(home, ".local", "bin"),
          join(home, ".bun", "bin"),
          join(home, ".claude", "local", "bin"),
          join(home, ".opencode", "bin"),
          join(home, ".grok", "bin"),
          join(home, ".devin", "bin"),
          join(home, ".kimi", "bin"),
          join(home, ".minimax", "bin"),
          join(home, ".omp", "bin"),
          join(home, ".pi", "bin"),
          "/opt/homebrew/bin",
          "/usr/local/bin",
        ];
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of extraDirs) {
    for (const bin of binaries) {
      for (const ext of exts) {
        const cand = join(dir, `${bin}${ext}`);
        if (existsSync(cand)) {
          if (platform !== "win32") {
            const nativeCodex = resolveNativeUnixCodexBinary(cand, platform);
            if (nativeCodex) return nativeCodex;
          }
          return cand;
        }
      }
    }
  }
  return null;
}

export const CLI_SUPPLY_DISK_CACHE_TTL_MS = 24 * 60 * 60_000;
const CLI_SUPPLY_MEM_CACHE_TTL_MS = 60_000;

interface PersistedCliSupplyCache {
  version: 1 | 2;
  savedAt: number;
  items: CliSupplyItemDTO[];
}

function readPersistedCliSupplyCache(cacheFilePath: string | null): CliSupplyItemDTO[] | null {
  if (!cacheFilePath || !existsSync(cacheFilePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(cacheFilePath, "utf8")) as Partial<PersistedCliSupplyCache>;
    if (
      raw &&
      (raw.version === 1 || raw.version === 2) &&
      typeof raw.savedAt === "number" &&
      Date.now() - raw.savedAt < CLI_SUPPLY_DISK_CACHE_TTL_MS &&
      Array.isArray(raw.items) &&
      raw.items.length > 0
    ) {
      return raw.items.map((item) => ({
        ...item,
        modes: item.modes ?? resolveCliWorkModes(item.id),
        defaultModeId: item.defaultModeId ?? resolveDefaultCliWorkMode(item.id),
      }));
    }
  } catch {
    // ignore corrupt disk cache
  }
  return null;
}

function writePersistedCliSupplyCache(
  cacheFilePath: string | null,
  items: CliSupplyItemDTO[],
): void {
  if (!cacheFilePath) return;
  try {
    mkdirSync(dirname(cacheFilePath), { recursive: true });
    const payload: PersistedCliSupplyCache = {
      version: 2,
      savedAt: Date.now(),
      items,
    };
    writeFileSync(cacheFilePath, JSON.stringify(payload), "utf8");
  } catch {
    // non-fatal disk cache write failure
  }
}

function resolvePreferredTransport(spec: DriverSpec, hasAcp: boolean): TransportMode {
  if (spec.id === "antigravity") return "stream_json";
  if (spec.nativeAcp && hasAcp) return "acp";
  return "stream_json";
}

function readFastSyncModelsForDriver(
  id: CliDriverId,
  executablePath: string,
  acpCacheFilePath: string | null,
): {
  defaultModelId: string | null;
  models: CliDetectedModelDTO[];
  probedModes?: CliWorkModeOptionDTO[];
  probedDefaultModeId?: string | null;
} {
  if (id === "claude") return probeClaudeModels();
  if (id === "codex") return probeCodexModels();
  if (id === "opencode") {
    if (openCodeModelsCache && openCodeModelsCache.models.length > 0) {
      return {
        defaultModelId: openCodeModelsCache.defaultModelId,
        models: openCodeModelsCache.models,
      };
    }
    return { defaultModelId: null, models: [] };
  }
  if (id === "pi") {
    if (piModelsCache && piModelsCache.models.length > 0) {
      return {
        defaultModelId: piModelsCache.defaultModelId,
        models: piModelsCache.models,
      };
    }
    return { defaultModelId: null, models: [] };
  }

  const spec = DRIVER_SPEC_BY_ID.get(id);
  const acpArgs = spec?.acpArgs ?? ["acp"];
  const env = { ...process.env, ...WINDOWS_BASE_AGENT_ENV };
  const cacheKey = computeAcpCatalogCacheKey(executablePath, acpArgs, env);
  const mem = acpCatalogMemoryCache.get(cacheKey);
  if (mem && mem.models.length > 0) {
    return {
      defaultModelId: mem.defaultModelId,
      models: mem.models,
      ...(mem.modes ? { probedModes: mem.modes } : {}),
      ...(mem.defaultModeId ? { probedDefaultModeId: mem.defaultModeId } : {}),
    };
  }
  const disk = readPersistedAcpCatalogCache(acpCacheFilePath, cacheKey);
  if (disk && disk.models.length > 0) {
    setAcpCatalogEntry(cacheKey, disk);
    return {
      defaultModelId: disk.defaultModelId,
      models: disk.models,
      ...(disk.modes ? { probedModes: disk.modes } : {}),
      ...(disk.defaultModeId ? { probedDefaultModeId: disk.defaultModeId } : {}),
    };
  }

  // Strictly zero hardcoded preset models for all extended native ACP CLIs.
  if (id !== "antigravity") {
    return { defaultModelId: null, models: [] };
  }

  return {
    defaultModelId: "gemini-4-neon",
    models: [
      {
        id: "gemini-4-neon",
        label: "Gemini 4 Neon",
        badge: "Default",
        contextWindows: ["200k", "1m"],
        thinkingLevels: ["low", "medium", "high", "extra"],
        supports1M: true,
        supportsFast: true,
      },
      {
        id: "gemini-4-carbon",
        label: "Gemini 4 Carbon",
        badge: "Carbon",
        contextWindows: ["200k", "1m"],
        thinkingLevels: ["low", "medium", "high"],
        supports1M: true,
        supportsFast: true,
      },
      {
        id: "gemini-helium",
        label: "Gemini Helium",
        badge: "Helium",
        contextWindows: ["200k", "1m"],
        thinkingLevels: ["low", "medium", "high", "extra"],
        supports1M: true,
        supportsFast: true,
      },
    ],
  };
}

export class CliSupplyRegistry {
  private cache: CliSupplyItemDTO[] | null = null;
  private diskCache: CliSupplyItemDTO[] | null = null;
  private lastProbeAt = 0;
  private listInFlight: { forceRefresh: boolean; promise: Promise<CliSupplyItemDTO[]> } | null = null;
  private readonly acpCacheFilePath: string | null;
  private readonly supplyCacheFilePath: string | null;

  constructor(cacheDir?: string) {
    this.acpCacheFilePath = cacheDir ? join(cacheDir, "acp-catalog-cache.json") : null;
    this.supplyCacheFilePath = cacheDir ? join(cacheDir, "cli-supply-cache.json") : null;
    this.diskCache = readPersistedCliSupplyCache(this.supplyCacheFilePath);
  }

  private async probeModelsForDriver(
    id: CliDriverId,
    executablePath: string,
    forceRefresh: boolean,
  ): Promise<{
    defaultModelId: string | null;
    models: CliDetectedModelDTO[];
    probedModes?: CliWorkModeOptionDTO[];
    probedDefaultModeId?: string | null;
  }> {
    if (id === "claude") return probeClaudeModels();
    if (id === "codex") return probeCodexModels();
    if (id === "opencode") return probeOpenCodeModels(executablePath, forceRefresh);
    if (id === "pi") return probePiModels(executablePath, forceRefresh);
    if (id === "antigravity") {
      return probeAntigravityModels(executablePath, forceRefresh, this.acpCacheFilePath);
    }
    const spec = DRIVER_SPEC_BY_ID.get(id);
    return probeNativeAcpCliModels(
      id,
      executablePath,
      spec?.acpArgs ?? ["acp"],
      forceRefresh,
      this.acpCacheFilePath,
    );
  }

  public getCached(): CliSupplyItemDTO[] | null {
    return this.cache;
  }

  /**
   * Zero-subprocess synchronous CLI supply snapshot for cold-boot `system.hello`:
   * 1) Returns live in-memory cache if already probed;
   * 2) Returns persisted disk cache (`cli-supply-cache.json`) if present & fresh (<24h);
   * 3) Otherwise performs pure filesystem/PATH detection (`Bun.which` + local config files)
   *    without spawning any CLI binary.
   */
  public listInstant(): CliSupplyItemDTO[] {
    if (this.cache) return this.cache;
    if (this.diskCache) return this.diskCache;
    return DRIVER_SPECS.map((spec): CliSupplyItemDTO => {
      const installPlan = resolveCliInstallPlan(spec.id);
      const exePath = findCliExecutableOnSystem(spec.binaries);
      if (!exePath) {
        const declaredModes = resolveCliWorkModes(spec.id);
        return {
          id: spec.id,
          displayName: spec.displayName,
          tier: spec.tier,
          installed: false,
          ready: false,
          executablePath: null,
          version: null,
          preferredTransport: resolvePreferredTransport(spec, spec.nativeAcp),
          supportsAcp: spec.nativeAcp,
          supportsStreamJson: spec.supportsStreamJson ?? true,
          supportsNativeFork: spec.supportsNativeFork,
          defaultModelId: null,
          models: [],
          modes: declaredModes,
          defaultModeId: resolveDefaultCliWorkMode(spec.id),
          installHint: spec.installHint,
          officialUrl: CLI_OFFICIAL_URLS[spec.id],
          installCommand: installPlan.command,
          installMethod: installPlan.method,
        };
      }
      const modelInfo = readFastSyncModelsForDriver(spec.id, exePath, this.acpCacheFilePath);
      const hasAcp = spec.nativeAcp || Boolean(spec.acpBinary && Bun.which(spec.acpBinary));
      const preferredTransport = resolvePreferredTransport(spec, hasAcp);
      const resolvedModes = resolveCliWorkModes(spec.id, modelInfo.probedModes);
      return {
        id: spec.id,
        displayName: spec.displayName,
        tier: spec.tier,
        installed: true,
        ready: true,
        executablePath: exePath,
        version: versionCache.get(exePath)?.version ?? null,
        preferredTransport,
        supportsAcp: hasAcp,
        supportsStreamJson: spec.supportsStreamJson ?? true,
        supportsNativeFork: spec.supportsNativeFork,
        defaultModelId: modelInfo.defaultModelId,
        models: modelInfo.models,
        modes: resolvedModes,
        defaultModeId: resolveDefaultCliWorkMode(spec.id, modelInfo.probedModes, modelInfo.probedDefaultModeId),
        officialUrl: CLI_OFFICIAL_URLS[spec.id],
        installCommand: installPlan.command,
        installMethod: installPlan.method,
      };
    });
  }

  public list(forceRefresh = false): Promise<CliSupplyItemDTO[]> {
    const now = Date.now();
    if (!forceRefresh && this.cache && now - this.lastProbeAt < CLI_SUPPLY_MEM_CACHE_TTL_MS) {
      return Promise.resolve(this.cache);
    }

    // Single-flight deduplication: concurrent cold-boot callers share one probe wave.
    if (this.listInFlight && (!forceRefresh || this.listInFlight.forceRefresh)) {
      return this.listInFlight.promise;
    }

    let entry: { forceRefresh: boolean; promise: Promise<CliSupplyItemDTO[]> } | null = null;
    const promise = (async (): Promise<CliSupplyItemDTO[]> => {
      try {
        const items = await Promise.all(
          DRIVER_SPECS.map(async (spec): Promise<CliSupplyItemDTO> => {
            const installPlan = resolveCliInstallPlan(spec.id);
            const exePath = findCliExecutableOnSystem(spec.binaries);

            if (!exePath) {
              return {
                id: spec.id,
                displayName: spec.displayName,
                tier: spec.tier,
                installed: false,
                ready: false,
                executablePath: null,
                version: null,
                preferredTransport: resolvePreferredTransport(spec, spec.nativeAcp),
                supportsAcp: spec.nativeAcp,
                supportsStreamJson: spec.supportsStreamJson ?? true,
                supportsNativeFork: spec.supportsNativeFork,
                defaultModelId: null,
                models: [],
                modes: resolveCliWorkModes(spec.id),
                defaultModeId: resolveDefaultCliWorkMode(spec.id),
                installHint: spec.installHint,
                officialUrl: CLI_OFFICIAL_URLS[spec.id],
                installCommand: installPlan.command,
                installMethod: installPlan.method,
              };
            }

            const [version, modelInfo] = await Promise.all([
              probeVersion(exePath, forceRefresh),
              this.probeModelsForDriver(spec.id, exePath, forceRefresh),
            ]);
            const hasAcp = spec.nativeAcp || Boolean(spec.acpBinary && Bun.which(spec.acpBinary));
            const preferredTransport = resolvePreferredTransport(spec, hasAcp);
            const resolvedModes = resolveCliWorkModes(spec.id, modelInfo.probedModes);

            return {
              id: spec.id,
              displayName: spec.displayName,
              tier: spec.tier,
              installed: true,
              ready: version !== null,
              executablePath: exePath,
              version,
              preferredTransport,
              supportsAcp: hasAcp,
              supportsStreamJson: spec.supportsStreamJson ?? true,
              supportsNativeFork: spec.supportsNativeFork,
              defaultModelId: modelInfo.defaultModelId,
              models: modelInfo.models,
              modes: resolvedModes,
              defaultModeId: resolveDefaultCliWorkMode(
                spec.id,
                modelInfo.probedModes,
                modelInfo.probedDefaultModeId,
              ),
              officialUrl: CLI_OFFICIAL_URLS[spec.id],
              installCommand: installPlan.command,
              installMethod: installPlan.method,
            };
          }),
        );

        this.cache = items;
        this.diskCache = items;
        this.lastProbeAt = Date.now();
        writePersistedCliSupplyCache(this.supplyCacheFilePath, items);
        return items;
      } finally {
        if (entry && this.listInFlight === entry) {
          this.listInFlight = null;
        }
      }
    })();

    entry = { forceRefresh, promise };
    this.listInFlight = entry;
    return promise;
  }

  public async getDriver(id: CliDriverId, forceRefresh = false): Promise<CliSupplyItemDTO | null> {
    const all = await this.list(forceRefresh);
    return all.find((d) => d.id === id) ?? null;
  }

  /**
   * Lightweight version-only refresh for all 4 CLIs without triggering heavy model catalog
   * handshakes (such as `agy acp` or `opencode models`). Keeps cached model catalogs intact
   * and resets `lastProbeAt` when `forceRefresh` is true so updated binaries re-probe cleanly.
   */
  public async refreshInstalledVersions(forceRefresh = true): Promise<CliSupplyItemDTO[]> {
    if (!forceRefresh && this.cache && Date.now() - this.lastProbeAt < 60_000) {
      return this.cache;
    }

    const prevById = new Map((this.cache ?? []).map((item) => [item.id, item]));
    const items = await Promise.all(
      DRIVER_SPECS.map(async (spec): Promise<CliSupplyItemDTO> => {
        const installPlan = resolveCliInstallPlan(spec.id);
        const exePath = findCliExecutableOnSystem(spec.binaries);

        const prev = prevById.get(spec.id);
        if (!exePath) {
          return {
            id: spec.id,
            displayName: spec.displayName,
            tier: spec.tier,
            installed: false,
            ready: false,
            executablePath: null,
            version: null,
            preferredTransport: resolvePreferredTransport(spec, spec.nativeAcp),
            supportsAcp: spec.nativeAcp,
            supportsStreamJson: spec.supportsStreamJson ?? true,
            supportsNativeFork: spec.supportsNativeFork,
            defaultModelId: null,
            models: [],
            modes: resolveCliWorkModes(spec.id),
            defaultModeId: resolveDefaultCliWorkMode(spec.id),
            installHint: spec.installHint,
            officialUrl: CLI_OFFICIAL_URLS[spec.id],
            installCommand: installPlan.command,
            installMethod: installPlan.method,
          };
        }

        const version = await probeVersion(exePath, forceRefresh);
        const hasAcp = spec.nativeAcp || Boolean(spec.acpBinary && Bun.which(spec.acpBinary));
        const preferredTransport = resolvePreferredTransport(spec, hasAcp);

        return {
          id: spec.id,
          displayName: spec.displayName,
          tier: spec.tier,
          installed: true,
          ready: version !== null,
          executablePath: exePath,
          version,
          preferredTransport,
          supportsAcp: hasAcp,
          supportsStreamJson: spec.supportsStreamJson ?? true,
          supportsNativeFork: spec.supportsNativeFork,
          defaultModelId: prev?.defaultModelId ?? null,
          models: prev?.models ?? [],
          modes: prev?.modes ?? resolveCliWorkModes(spec.id),
          defaultModeId: prev?.defaultModeId ?? resolveDefaultCliWorkMode(spec.id),
          officialUrl: CLI_OFFICIAL_URLS[spec.id],
          installCommand: installPlan.command,
          installMethod: installPlan.method,
        };
      }),
    );

    if (this.cache) {
      this.cache = items;
    }
    if (forceRefresh) {
      this.lastProbeAt = 0;
    }
    return items;
  }

  /** Cached Antigravity tier label from the ACP catalog probe (no process spawn). */
  public getAntigravityTierName(): string | null {
    return getCachedAntigravityTierName();
  }
}
