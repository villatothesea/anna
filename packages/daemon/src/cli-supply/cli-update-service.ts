import {
  CLI_DRIVER_IDS,
  type CliDriverId,
  type CliSupplyItemDTO,
  type CliUpdateInfoDTO,
  type CliUpdateStatus,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import { Win32ProcessTreeGuard } from "../harness/win32-job.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";
import { type CliSupplyRegistry, resolveWindowsCliExecutable } from "./registry.ts";

export const ALL_CLI_DRIVERS: readonly CliDriverId[] = CLI_DRIVER_IDS;

/**
 * Public npm package names for official CLI latest-version lookups.
 * `null` indicates a standalone / non-npm CLI that degrades gracefully without error.
 */
export const CLI_NPM_PACKAGES: Readonly<Record<CliDriverId, string | null>> = {
  antigravity: null,
  claude: "@anthropic-ai/claude-code",
  codex: "@openai/codex",
  devin: "devin",
  gemini: "@google/gemini-cli",
  grok: null,
  kimi: "@moonshot-ai/kimi-code",
  minimax: "@minimax-ai/code",
  omp: "@oh-my-pi/pi-coding-agent",
  opencode: "opencode-ai",
  pi: "@earendil-works/pi-coding-agent",
  qwen: "@qwen-code/qwen-code",
};

const DEFAULT_FETCH_TIMEOUT_MS = 5_000;
const DEFAULT_CACHE_TTL_MS = 30 * 60_000;
const DEFAULT_UPDATE_TIMEOUT_MS = 180_000;
const DEFAULT_IDLE_POLL_INTERVAL_MS = 2_000;

export interface CliLatestVersionFetchContext {
  timeoutMs: number;
  signal: AbortSignal;
}

export type CliLatestVersionFetcher = (
  cli: CliDriverId,
  ctx: CliLatestVersionFetchContext,
) => Promise<string | null>;

export interface CliUpdateCommandRequest {
  cli: CliDriverId;
  command: string;
  argv: string[];
  timeoutMs: number;
}

export interface CliUpdateCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type CliUpdateCommandRunner = (
  req: CliUpdateCommandRequest,
) => Promise<CliUpdateCommandResult>;

export interface CliUpdateServiceOptions {
  cliRegistry: Pick<CliSupplyRegistry, "list" | "getDriver"> &
    Partial<Pick<CliSupplyRegistry, "refreshInstalledVersions">>;
  journal?: Pick<EventJournal, "emitTransient">;
  isCliBusy: (cli: CliDriverId) => boolean;
  fetchLatestVersion?: CliLatestVersionFetcher;
  runUpdateCommand?: CliUpdateCommandRunner;
  fetchTimeoutMs?: number;
  cacheTtlMs?: number;
  updateTimeoutMs?: number;
  idlePollIntervalMs?: number;
  now?: () => number;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

interface InternalCliUpdateState extends CliUpdateInfoDTO {
  lastCheckSucceeded: boolean;
}

/**
 * Extracts a normalized SemVer string (e.g. `2.1.10`, `0.112.0-beta.1`) from arbitrary CLI output.
 * Returns `null` when no valid `X.Y.Z` semver token is present.
 */
export function extractSemver(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = raw.trim().match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/);
  return match?.[1] ?? null;
}

function parseSemver(ver: string): ParsedSemver | null {
  const normalized = extractSemver(ver);
  if (!normalized) return null;
  // Strip optional +build metadata per SemVer 2.0.0
  const noBuild = normalized.split("+", 1)[0] ?? normalized;
  const dashIdx = noBuild.indexOf("-");
  const core = dashIdx >= 0 ? noBuild.slice(0, dashIdx) : noBuild;
  const preRaw = dashIdx >= 0 ? noBuild.slice(dashIdx + 1) : "";
  const parts = core.split(".");
  if (parts.length !== 3) return null;
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  const patch = Number(parts[2]);
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) {
    return null;
  }
  const prerelease = preRaw ? preRaw.split(".").filter(Boolean) : [];
  return { major, minor, patch, prerelease };
}

/**
 * Compares two SemVer strings (`-1` if `a < b`, `0` if `a === b`, `1` if `a > b`).
 * Follows SemVer 2.0.0 precedence rules (including prerelease identifiers).
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return a.localeCompare(b);
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1; // stable > prerelease
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const idA = aPre[i];
    const idB = bPre[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;

    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const nA = Number(idA);
      const nB = Number(idB);
      if (nA !== nB) return nA < nB ? -1 : 1;
    } else if (numA !== numB) {
      // Numeric identifiers always have lower precedence than non-numeric identifiers
      return numA ? -1 : 1;
    } else {
      return idA < idB ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Returns `true` iff both `installed` and `latest` contain valid SemVer strings
 * and `latest > installed`.
 */
export function isVersionNewer(
  installed: string | null | undefined,
  latest: string | null | undefined,
): boolean {
  const inst = extractSemver(installed);
  const lat = extractSemver(latest);
  if (!inst || !lat) return false;
  return compareSemver(lat, inst) > 0;
}

function isNpmLikeExecutablePath(executablePath: string | null | undefined): boolean {
  if (!executablePath) return false;
  return /(?:^|[\\/])(npm|node_modules|pnpm|yarn|volta|nvm)[\\/]/i.test(executablePath);
}

/**
 * Resolves the transparent display update command and executable argv for each CLI.
 */
export function resolveCliUpdateCommand(
  cli: CliDriverId,
  executablePath?: string | null,
): { command: string; argv: string[] } {
  const npmBin = Bun.which("npm") ?? "npm";
  switch (cli) {
    case "claude": {
      if (executablePath && !isNpmLikeExecutablePath(executablePath)) {
        return {
          command: "claude update",
          argv: [executablePath, "update"],
        };
      }
      return {
        command: "npm install -g @anthropic-ai/claude-code@latest",
        argv: [npmBin, "install", "-g", "@anthropic-ai/claude-code@latest"],
      };
    }
    case "codex":
      return {
        command: "npm install -g @openai/codex@latest",
        argv: [npmBin, "install", "-g", "@openai/codex@latest"],
      };
    case "opencode":
      return {
        command: "npm install -g opencode-ai@latest",
        argv: [npmBin, "install", "-g", "opencode-ai@latest"],
      };
    case "antigravity":
      return {
        command: "agy update",
        argv: [executablePath || Bun.which("agy") || "agy", "update"],
      };
    case "grok":
      return {
        command: "grok update",
        argv: [executablePath || Bun.which("grok") || "grok", "update"],
      };
    case "devin":
      if (executablePath && !isNpmLikeExecutablePath(executablePath)) {
        return {
          command: "devin update",
          argv: [executablePath, "update"],
        };
      }
      return {
        command: "npm install -g devin@latest",
        argv: [npmBin, "install", "-g", "devin@latest"],
      };
    case "omp":
      if (executablePath && !isNpmLikeExecutablePath(executablePath)) {
        return {
          command: "omp update",
          argv: [executablePath, "update"],
        };
      }
      return {
        command: "bun install -g @oh-my-pi/pi-coding-agent@latest",
        argv: [Bun.which("bun") ?? "bun", "install", "-g", "@oh-my-pi/pi-coding-agent@latest"],
      };
    case "pi":
      return {
        command: "pi update self",
        argv: [executablePath || Bun.which("pi") || "pi", "update", "self"],
      };
    case "gemini":
      return {
        command: "npm install -g @google/gemini-cli@latest",
        argv: [npmBin, "install", "-g", "@google/gemini-cli@latest"],
      };
    case "qwen":
      return {
        command: "npm install -g @qwen-code/qwen-code@latest",
        argv: [npmBin, "install", "-g", "@qwen-code/qwen-code@latest"],
      };
    case "kimi":
      return {
        command: "npm install -g @moonshot-ai/kimi-code@latest",
        argv: [npmBin, "install", "-g", "@moonshot-ai/kimi-code@latest"],
      };
    case "minimax":
      if (executablePath && !isNpmLikeExecutablePath(executablePath)) {
        return {
          command: "mcode update",
          argv: [executablePath, "update"],
        };
      }
      return {
        command: "npm install -g @minimax-ai/code@latest",
        argv: [npmBin, "install", "-g", "@minimax-ai/code@latest"],
      };
  }
}

/**
 * Default npm registry latest-version fetcher with strict timeout via AbortSignal.
 * Internal CLIs without a public npm package (such as `antigravity`) return `null` cleanly.
 */
export async function defaultFetchLatestVersion(
  cli: CliDriverId,
  ctx: CliLatestVersionFetchContext,
): Promise<string | null> {
  const pkg = CLI_NPM_PACKAGES[cli];
  if (!pkg) return null;

  const url = `https://registry.npmjs.org/${pkg}/latest`;
  const res = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: ctx.signal,
  });
  if (!res.ok) {
    throw new Error(`Registry HTTP ${res.status} for ${pkg}`);
  }
  const data = (await res.json()) as { version?: unknown };
  if (typeof data?.version !== "string" || !data.version.trim()) {
    return null;
  }
  return extractSemver(data.version) ?? data.version.trim();
}

/**
 * Default update command runner using `resolveWindowsCliExecutable` + Win32 JobObject tree cleanup.
 */
export async function defaultRunUpdateCommand(
  req: CliUpdateCommandRequest,
): Promise<CliUpdateCommandResult> {
  const [exe, ...args] = req.argv;
  if (!exe) {
    throw new Error(`Empty update command for ${req.cli}`);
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

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (!timedOut) {
      treeGuard.untrackPid(proc.pid);
    }
    if (timedOut) {
      return {
        exitCode: 124,
        stdout,
        stderr: stderr || `Update command timed out after ${req.timeoutMs}ms`,
      };
    }
    return { exitCode, stdout, stderr };
  } finally {
    if (timer) clearTimeout(timer);
    await treeGuard.killTree().catch(() => {});
  }
}

function summarizeCommandFailure(res: CliUpdateCommandResult, command: string): string {
  const combined = (res.stderr || res.stdout || "").trim();
  if (!combined) {
    return `Command \`${command}\` exited with code ${res.exitCode}`;
  }
  const tailLines = combined.split(/\r?\n/).slice(-4).join(" ").trim();
  const clipped = tailLines.length > 360 ? `${tailLines.slice(0, 357)}...` : tailLines;
  return `Exit ${res.exitCode}: ${clipped}`;
}

export class CliUpdateService {
  private readonly cliRegistry: Pick<CliSupplyRegistry, "list" | "getDriver"> &
    Partial<Pick<CliSupplyRegistry, "refreshInstalledVersions">>;
  private readonly journal?: Pick<EventJournal, "emitTransient">;
  private readonly busyChecker: (cli: CliDriverId) => boolean;
  private readonly fetchLatestVersion: CliLatestVersionFetcher;
  private readonly runUpdateCommand: CliUpdateCommandRunner;
  private readonly fetchTimeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly updateTimeoutMs: number;
  private readonly idlePollIntervalMs: number;
  private readonly now: () => number;

  private readonly states = new Map<CliDriverId, InternalCliUpdateState>();
  private readonly inFlightChecks = new Map<CliDriverId, Promise<CliUpdateInfoDTO>>();
  private readonly activeUpdates = new Map<CliDriverId, Promise<void>>();
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private idlePollTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(options: CliUpdateServiceOptions) {
    this.cliRegistry = options.cliRegistry;
    this.journal = options.journal;
    this.busyChecker = options.isCliBusy;
    this.fetchLatestVersion = options.fetchLatestVersion ?? defaultFetchLatestVersion;
    this.runUpdateCommand = options.runUpdateCommand ?? defaultRunUpdateCommand;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.updateTimeoutMs = options.updateTimeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;
    this.idlePollIntervalMs = options.idlePollIntervalMs ?? DEFAULT_IDLE_POLL_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());

    for (const cli of ALL_CLI_DRIVERS) {
      this.states.set(cli, {
        cli,
        installedVersion: null,
        latestVersion: null,
        updateAvailable: false,
        updateCommand: resolveCliUpdateCommand(cli, null).command,
        status: "idle",
        checkedAt: null,
        error: null,
        lastCheckSucceeded: false,
      });
    }
  }

  /** Returns `true` if any active agent turn is currently using `cli`. */
  public isCliBusy(cli: CliDriverId): boolean {
    try {
      return Boolean(this.busyChecker(cli));
    } catch {
      return false;
    }
  }

  /** Returns a defensive copy of all 4 CLI update records in canonical order. */
  public getSnapshot(): CliUpdateInfoDTO[] {
    return ALL_CLI_DRIVERS.map((cli) => this.toDto(this.states.get(cli)!));
  }

  /** Returns a defensive copy of one CLI update record. */
  public getUpdateInfo(cli: CliDriverId): CliUpdateInfoDTO {
    return this.toDto(this.states.get(cli)!);
  }

  /** Schedules a delayed non-blocking silent update check after daemon startup. */
  public scheduleStartupCheck(delayMs = 8_000): void {
    if (this.stopped) return;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      if (this.stopped) return;
      void this.checkUpdates({ force: false }).catch(() => {});
    }, delayMs);
    this.startupTimer.unref?.();
  }

  /** Stops all background timers and prevents new queued updates from launching during shutdown. */
  public stop(): void {
    this.stopped = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    this.stopIdlePollTimer();
  }

  /**
   * Checks installed vs. latest versions for one or all 4 CLIs.
   * Respects the 30-minute memory cache unless `force: true`, enforces the 5s fetch timeout,
   * and degrades gracefully (`updateAvailable: false`, never throwing) on network or source issues.
   */
  public async checkUpdates(input?: {
    cli?: CliDriverId;
    force?: boolean;
  }): Promise<CliUpdateInfoDTO[]> {
    const targets: CliDriverId[] = input?.cli ? [input.cli] : [...ALL_CLI_DRIVERS];
    const force = Boolean(input?.force);

    let supplyByCli = new Map<CliDriverId, CliSupplyItemDTO>();
    try {
      const supplyList = this.cliRegistry.refreshInstalledVersions
        ? await this.cliRegistry.refreshInstalledVersions(force)
        : await this.cliRegistry.list(force);
      supplyByCli = new Map(supplyList.map((item) => [item.id, item]));
    } catch {
      // Graceful fallback if registry probing fails
    }

    const results = await Promise.all(
      targets.map((cli) => this.checkSingleCli(cli, supplyByCli.get(cli) ?? null, force)),
    );
    return results;
  }

  /**
   * Requests an update for `cli`.
   * - If `!isCliBusy(cli)`: transitions immediately to `"updating"` and executes asynchronously in background.
   * - If `isCliBusy(cli)`: NEVER interrupts active agents; marks `"queued_idle"` and auto-runs once idle.
   */
  public async requestUpdate(
    cli: CliDriverId,
  ): Promise<{ update: CliUpdateInfoDTO; queuedUntilIdle: boolean }> {
    const state = this.states.get(cli)!;

    // Idempotent when already running an update
    if (state.status === "updating" || this.activeUpdates.has(cli)) {
      return { update: this.toDto(state), queuedUntilIdle: false };
    }

    // Refresh executable path & transparent update command from registry if available
    let supply: CliSupplyItemDTO | null = null;
    try {
      supply = await this.cliRegistry.getDriver(cli, false);
    } catch {
      supply = null;
    }
    if (supply) {
      state.installedVersion = supply.version;
      state.updateCommand = resolveCliUpdateCommand(cli, supply.executablePath).command;
    }

    if (this.isCliBusy(cli)) {
      if (state.status !== "queued_idle" || state.error !== null) {
        state.status = "queued_idle";
        state.error = null;
        this.broadcastUpdates();
      }
      this.ensureIdlePollTimer();
      return { update: this.toDto(state), queuedUntilIdle: true };
    }

    state.status = "updating";
    state.error = null;
    this.broadcastUpdates();
    this.launchBackgroundUpdate(cli, supply?.executablePath ?? null);
    return { update: this.toDto(state), queuedUntilIdle: false };
  }

  /**
   * Turn-completion hook: whenever an agent turn ends (or the safety idle timer ticks),
   * checks whether any `"queued_idle"` CLI is now completely idle and launches its update.
   */
  public onCliIdleCheck(cli?: CliDriverId): void {
    if (this.stopped) return;
    const targets: CliDriverId[] = cli ? [cli] : [...ALL_CLI_DRIVERS];
    for (const target of targets) {
      const state = this.states.get(target)!;
      if (state.status !== "queued_idle") continue;
      if (this.activeUpdates.has(target)) continue;
      if (this.isCliBusy(target)) continue;

      state.status = "updating";
      state.error = null;
      this.broadcastUpdates();
      this.launchBackgroundUpdate(target, null);
    }

    if (!this.hasQueuedIdleCli()) {
      this.stopIdlePollTimer();
    }
  }

  /** Awaits active background update promise(s) — helpful for deterministic tests. */
  public async waitForPendingUpdates(cli?: CliDriverId): Promise<void> {
    if (cli) {
      const pending = this.activeUpdates.get(cli);
      if (pending) await pending;
      return;
    }
    await Promise.all([...this.activeUpdates.values()]);
  }

  private async checkSingleCli(
    cli: CliDriverId,
    supply: CliSupplyItemDTO | null,
    force: boolean,
  ): Promise<CliUpdateInfoDTO> {
    const state = this.states.get(cli)!;
    if (supply) {
      state.installedVersion = supply.version;
      state.updateCommand = resolveCliUpdateCommand(cli, supply.executablePath).command;
    }

    const nowMs = this.now();
    const cacheValid =
      !force &&
      state.lastCheckSucceeded &&
      state.checkedAt !== null &&
      nowMs - state.checkedAt < this.cacheTtlMs;

    if (cacheValid) {
      state.updateAvailable = isVersionNewer(state.installedVersion, state.latestVersion);
      return this.toDto(state);
    }

    if (!force) {
      const existing = this.inFlightChecks.get(cli);
      if (existing) return existing;
    }

    const run = (async (): Promise<CliUpdateInfoDTO> => {
      const isActiveUpdateLifecycle =
        state.status === "queued_idle" || state.status === "updating";
      const prevStatus: CliUpdateStatus = state.status;

      if (!isActiveUpdateLifecycle) {
        state.status = "checking";
        state.error = null;
        this.broadcastUpdates();
      }

      try {
        const latest = await this.fetchWithTimeout(cli);
        const normalizedLatest = latest ? (extractSemver(latest) ?? latest.trim()) : null;
        state.latestVersion = normalizedLatest;
        state.updateAvailable = isVersionNewer(state.installedVersion, state.latestVersion);
        state.checkedAt = this.now();
        state.lastCheckSucceeded = true;
        state.error = null;
        if (state.status === "checking") {
          state.status = prevStatus === "updated" && !state.updateAvailable ? "updated" : "idle";
        }
      } catch (err) {
        // Graceful degradation: never crash or throw; keep updateAvailable = false
        state.latestVersion = null;
        state.updateAvailable = false;
        state.checkedAt = this.now();
        state.lastCheckSucceeded = false;
        state.error = err instanceof Error ? err.message : String(err);
        if (state.status === "checking") {
          state.status = "idle";
        }
      }

      this.broadcastUpdates();
      return this.toDto(state);
    })().finally(() => {
      if (this.inFlightChecks.get(cli) === run) {
        this.inFlightChecks.delete(cli);
      }
    });

    this.inFlightChecks.set(cli, run);
    return run;
  }

  private async fetchWithTimeout(cli: CliDriverId): Promise<string | null> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`Version check timed out after ${this.fetchTimeoutMs}ms`));
      }, this.fetchTimeoutMs);
      timer.unref?.();
    });

    try {
      return await Promise.race([
        this.fetchLatestVersion(cli, {
          timeoutMs: this.fetchTimeoutMs,
          signal: controller.signal,
        }),
        timeoutPromise,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private launchBackgroundUpdate(cli: CliDriverId, knownExecutablePath: string | null): void {
    if (this.activeUpdates.has(cli) || this.stopped) return;

    const task = (async () => {
      const state = this.states.get(cli)!;
      try {
        let exePath = knownExecutablePath;
        if (!exePath) {
          try {
            const supply = await this.cliRegistry.getDriver(cli, false);
            exePath = supply?.executablePath ?? null;
          } catch {
            exePath = null;
          }
        }

        const resolved = resolveCliUpdateCommand(cli, exePath);
        state.updateCommand = resolved.command;

        const res = await this.runUpdateCommand({
          cli,
          command: resolved.command,
          argv: resolved.argv,
          timeoutMs: this.updateTimeoutMs,
        });

        if (this.stopped) return;

        if (res.exitCode !== 0) {
          state.status = "error";
          state.error = summarizeCommandFailure(res, resolved.command);
          this.broadcastUpdates();
          return;
        }

        // Refresh CliSupplyRegistry so the newly installed version is reflected immediately
        try {
          const refreshed = this.cliRegistry.refreshInstalledVersions
            ? await this.cliRegistry.refreshInstalledVersions(true)
            : await this.cliRegistry.list(true);
          const updatedSupply = refreshed.find((d) => d.id === cli);
          if (updatedSupply) {
            state.installedVersion = updatedSupply.version;
            state.updateCommand = resolveCliUpdateCommand(
              cli,
              updatedSupply.executablePath,
            ).command;
          }
        } catch {
          // Keep existing installedVersion if post-update probe fails transiently
        }

        state.updateAvailable = isVersionNewer(state.installedVersion, state.latestVersion);
        state.status = "updated";
        state.error = null;
        state.checkedAt = this.now();
        this.broadcastUpdates();
      } catch (err) {
        if (this.stopped) return;
        state.status = "error";
        state.error = err instanceof Error ? err.message : String(err);
        this.broadcastUpdates();
      }
    })().finally(() => {
      this.activeUpdates.delete(cli);
      if (!this.hasQueuedIdleCli()) {
        this.stopIdlePollTimer();
      }
    });

    this.activeUpdates.set(cli, task);
  }

  private hasQueuedIdleCli(): boolean {
    for (const state of this.states.values()) {
      if (state.status === "queued_idle") return true;
    }
    return false;
  }

  private ensureIdlePollTimer(): void {
    if (this.stopped || this.idlePollTimer || this.idlePollIntervalMs <= 0) return;
    this.idlePollTimer = setInterval(() => {
      this.onCliIdleCheck();
    }, this.idlePollIntervalMs);
    this.idlePollTimer.unref?.();
  }

  private stopIdlePollTimer(): void {
    if (this.idlePollTimer) {
      clearInterval(this.idlePollTimer);
      this.idlePollTimer = null;
    }
  }

  private broadcastUpdates(): void {
    if (!this.journal || this.stopped) return;
    try {
      this.journal.emitTransient({
        type: "cli.updatesChanged",
        payload: { updates: this.getSnapshot() },
      });
    } catch {
      // isolate broadcast errors
    }
  }

  private toDto(state: InternalCliUpdateState): CliUpdateInfoDTO {
    return {
      cli: state.cli,
      installedVersion: state.installedVersion,
      latestVersion: state.latestVersion,
      updateAvailable: state.updateAvailable,
      updateCommand: state.updateCommand,
      status: state.status,
      checkedAt: state.checkedAt,
      error: state.error ?? null,
    };
  }
}
