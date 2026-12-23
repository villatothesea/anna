/**
 * Compliant Local CLI Account Manager (Single-Active Mutually Exclusive).
 * STRICT SECURITY REDLINE:
 * - Only invokes official CLI native auth/login/logout/status commands.
 * - NEVER extracts, stores, pools, or proxies OAuth tokens.
 * - NEVER polls Antigravity remote quota endpoints and enforces cooldown on Antigravity account switches.
 */
import {
  AnnaRpcError,
  CLI_DRIVER_IDS,
  JSON_RPC_ERRORS,
  type CliAccountDTO,
  type CliAccountStatusDTO,
  type CliDriverId,
} from "@anna/shared";
import type { Repositories } from "../db/repos/index.ts";
import {
  resolveWindowsCliExecutable,
  type CliSupplyRegistry,
} from "../cli-supply/registry.ts";
import { WINDOWS_BASE_AGENT_ENV } from "../worktree/git.ts";
import {
  formatCliPlanLabel,
  isExplicitAgyLoggedOutOutput,
  isLegacyPlaceholderEmail,
  isProbeTimeout,
  parseAgyLoginStatus,
  parseCodexLoginStatus,
  parseDevinAuthStatus,
  parseGrokLoginStatus,
} from "./cli-account-labels.ts";

export interface CliAuthCommandRunner {
  runCommand(
    executablePath: string,
    args: string[],
    timeoutMs?: number,
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

const defaultRunner: CliAuthCommandRunner = {
  async runCommand(executablePath, args, timeoutMs = 8000) {
    const { cmd } = resolveWindowsCliExecutable(executablePath, args);
    const proc = Bun.spawn(cmd, {
      env: WINDOWS_BASE_AGENT_ENV,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    return {
      exitCode: timedOut ? 124 : exitCode,
      stdout,
      stderr: timedOut ? `Timed out after ${timeoutMs}ms\n${stderr}` : stderr,
    };
  },
};

interface CliLoginInput {
  driver: CliDriverId;
  label?: string;
  accountId?: string;
  email?: string;
}

interface CliLoginResult {
  driver: CliDriverId;
  started: boolean;
  account: CliAccountDTO;
  command: string;
  authUrl?: string;
  message: string;
}

const ANTIGRAVITY_SWITCH_COOLDOWN_MS = 60_000;

export class CliAccountService {
  private readonly repos: Repositories;
  private readonly registry: CliSupplyRegistry;
  private runner: CliAuthCommandRunner;
  private lastAntigravitySwitchAt = 0;
  private initialProbeDone = false;
  private initialProbePromise: Promise<void> | null = null;

  constructor(
    repos: Repositories,
    registry: CliSupplyRegistry,
    runner: CliAuthCommandRunner = defaultRunner,
  ) {
    this.repos = repos;
    this.registry = registry;
    this.runner = runner;
  }

  public setCommandRunnerForTest(runner: CliAuthCommandRunner): void {
    this.runner = runner;
  }

  private onAccountsChanged: ((driver: CliDriverId, accounts: CliAccountDTO[]) => void) | null = null;
  private onAuthSessionChanged: ((driver: CliDriverId) => void) | null = null;

  /** Called whenever a driver's stored accounts change (probe/login/logout) so clients can be told. */
  public setOnAccountsChanged(cb: ((driver: CliDriverId, accounts: CliAccountDTO[]) => void) | null): void {
    this.onAccountsChanged = cb;
  }

  /** Called whenever an explicit auth mutation (login / logout / switchAccount) completes for a driver. */
  public setOnAuthSessionChanged(cb: ((driver: CliDriverId) => void) | null): void {
    this.onAuthSessionChanged = cb;
  }

  private accountsSignature(driver: CliDriverId): string {
    // `lastLoginAt` is bumped on every upsert; it is not a user-visible change.
    return JSON.stringify(
      this.repos.cliAccounts
        .listByDriver(driver)
        .map((a) => [a.id, a.label, a.accountEmail, a.planLabel, a.isActive]),
    );
  }

  private async trackAccountChanges<T>(driver: CliDriverId, run: () => Promise<T>): Promise<T> {
    const before = this.accountsSignature(driver);
    try {
      return await run();
    } finally {
      if (this.onAccountsChanged && this.accountsSignature(driver) !== before) {
        try {
          this.onAccountsChanged(driver, this.repos.cliAccounts.listByDriver(driver));
        } catch {
          // never let a listener break the RPC
        }
      }
    }
  }

  private getNativeCommands(driver: CliDriverId): {
    statusArgs: string[] | null;
    loginArgs: string[];
    logoutArgs: string[];
  } {
    switch (driver) {
      case "claude":
        return {
          statusArgs: ["auth", "status"],
          loginArgs: ["auth", "login"],
          logoutArgs: ["auth", "logout"],
        };
      case "codex":
        return {
          statusArgs: ["login", "status"],
          loginArgs: ["login"],
          logoutArgs: ["logout"],
        };
      case "opencode":
        return {
          statusArgs: ["auth", "list"],
          loginArgs: ["auth", "login"],
          logoutArgs: ["auth", "logout"],
        };
      case "antigravity":
        // Official agy subcommands (`agy login --status` is local + read-only; exit 0 = signed in).
        // Strictly NEVER poll remote Antigravity quota endpoints.
        return {
          statusArgs: ["login", "--status"],
          loginArgs: ["login"],
          logoutArgs: ["logout"],
        };
      case "grok":
        // Verified on real `grok 1.0.97`: `grok models` prints "You are logged in with ..." or "You are not authenticated."
        return {
          statusArgs: ["models"],
          loginArgs: ["login"],
          logoutArgs: ["logout"],
        };
      case "devin":
        // Verified on real `devin 3000.11.3`: `devin auth status|login|logout`
        return {
          statusArgs: ["auth", "status"],
          loginArgs: ["auth", "login"],
          logoutArgs: ["auth", "logout"],
        };
      case "pi":
        // Verified on real `pi 1.7.0`: `pi auth login|logout` (per-provider; check requires --provider/--model)
        return {
          statusArgs: null,
          loginArgs: ["auth", "login"],
          logoutArgs: ["auth", "logout"],
        };
      case "minimax":
        // Verified from official `@minimax-ai/code@0.9.2`: `mcode login` / `mcode logout`
        return {
          statusArgs: null,
          loginArgs: ["login"],
          logoutArgs: ["logout"],
        };
      case "omp":
      case "gemini":
      case "qwen":
      case "kimi":
        // Interactive TUI `/login` / `/auth` or API-key env authentication; no standalone status subcommand.
        return {
          statusArgs: null,
          loginArgs: [],
          logoutArgs: [],
        };
    }
  }

  /**
   * Probes all installed local CLIs that support native status commands once on daemon boot/first hello so
   * `Settings -> Providers` immediately shows real logged-in accounts.
   */
  public async ensureInitialProbed(): Promise<void> {
    if (this.initialProbeDone) return;
    if (this.initialProbePromise) return this.initialProbePromise;
    this.initialProbePromise = (async () => {
      try {
        const probeTargets = CLI_DRIVER_IDS.filter((d) => this.getNativeCommands(d).statusArgs !== null);
        await Promise.allSettled(probeTargets.map((d) => this.accountStatus(d)));
      } finally {
        this.initialProbeDone = true;
        this.initialProbePromise = null;
      }
    })();
    return this.initialProbePromise;
  }

  private extractEmailAndPlan(raw: string): { email: string | null; plan: string | null; jsonLoggedIn?: boolean } {
    try {
      const trimmed = raw.trim();
      if (trimmed.startsWith("{")) {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const email = typeof parsed.email === "string" && parsed.email.trim() ? parsed.email.trim() : null;
        const plan =
          (typeof parsed.planTier === "string" && parsed.planTier.trim()) ||
          (typeof parsed.subscriptionType === "string" && parsed.subscriptionType.trim()) ||
          (typeof parsed.plan === "string" && parsed.plan.trim()) ||
          null;
        const jsonLoggedIn = typeof parsed.loggedIn === "boolean" ? parsed.loggedIn : undefined;
        return { email, plan, jsonLoggedIn };
      }
    } catch {
      // fall through to regex parsing
    }
    const emailMatch = raw.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    let plan: string | null = null;
    const planMatch = raw.match(/(?:planTier|subscriptionType|plan|subscription|tier)["']?\s*[:=]\s*["']?([^\r\n,})"]+)/i);
    if (planMatch?.[1]) {
      plan = planMatch[1].trim();
    }
    return {
      email: emailMatch ? emailMatch[0] : null,
      plan,
    };
  }

  private readonly statusInFlight = new Map<CliDriverId, Promise<CliAccountStatusDTO>>();

  /** Concurrent callers for the same driver share one probe (one CLI spawn, at most one broadcast). */
  public accountStatus(driver: CliDriverId): Promise<CliAccountStatusDTO> {
    const pending = this.statusInFlight.get(driver);
    if (pending) return pending;
    const run = this.trackAccountChanges(driver, () => this.probeAccountStatus(driver)).finally(() => {
      this.statusInFlight.delete(driver);
    });
    this.statusInFlight.set(driver, run);
    return run;
  }

  private async probeAccountStatus(driver: CliDriverId): Promise<CliAccountStatusDTO> {
    const supply = await this.registry.getDriver(driver);
    const cmds = this.getNativeCommands(driver);
    let existingActive = this.repos.cliAccounts.getActive(driver);

    // Older builds stored a fake "原生 CLI 已托管" Antigravity row; it is not an account → drop it.
    if (existingActive && isLegacyPlaceholderEmail(existingActive.accountEmail)) {
      this.repos.cliAccounts.remove(existingActive.id);
      existingActive = null;
    }

    let loggedIn = Boolean(existingActive);
    let currentEmail = existingActive?.accountEmail ?? null;
    let currentPlan = formatCliPlanLabel(existingActive?.planLabel);
    let rawStatus = "";

    if (driver === "antigravity") {
      // Compliance rule: never poll remote quota for Antigravity.
      // Email: official read-only `agy login --status` ("Signed in as x@y (Google OAuth).", exit 0/1).
      // Tier: `_meta.antigravity.tier.name` from the ACP `session/new` response, cached by the catalog probe.
      if (!supply?.installed || !supply.executablePath || !cmds.statusArgs) {
        rawStatus = "Antigravity CLI not installed on PATH.";
        return this.buildStatus(driver, false, null, null, rawStatus);
      }
      const tierName = this.registry.getAntigravityTierName();
      const tierNote = tierName ? `Tier (ACP session/new): ${tierName}.` : "";
      let status: ReturnType<typeof parseAgyLoginStatus> | null = null;
      try {
        const res = await this.runner.runCommand(supply.executablePath, cmds.statusArgs, 6000);
        rawStatus = [res.stdout.trim(), res.stderr.trim(), tierNote].filter(Boolean).join("\n");
        if (!isProbeTimeout(res)) {
          const combined = `${res.stdout}\n${res.stderr}`;
          const parsed = parseAgyLoginStatus(combined, res.exitCode);
          if (parsed.loggedIn) {
            status = parsed;
          } else if (isExplicitAgyLoggedOutOutput(combined)) {
            status = parsed;
          } else {
            // Abnormal exit code or ambiguous error output without an explicit signed-out message:
            // treat as unknown so we never clear a valid active Antigravity login.
            status = null;
          }
        }
      } catch (err) {
        rawStatus = [err instanceof Error ? err.message : String(err), tierNote].filter(Boolean).join("\n");
      }

      if (status && !status.loggedIn) {
        this.repos.cliAccounts.deactivateAll(driver);
        return this.buildStatus(driver, false, null, null, rawStatus);
      }
      if (!status) {
        // Status unknown (timeout/spawn error): fall back to the cached ACP tier as the sign-in signal.
        if (!tierName) return this.buildStatus(driver, loggedIn, currentEmail, currentPlan, rawStatus);
        status = { loggedIn: true, email: null, authMethod: null };
      }

      const email = status.email ?? currentEmail;
      const sameAccount = !existingActive?.accountEmail || !email ||
        existingActive.accountEmail.toLowerCase() === email.toLowerCase();
      currentEmail = email;
      currentPlan = tierName ?? (sameAccount ? currentPlan : null);
      loggedIn = true;
      if (
        !existingActive ||
        !sameAccount ||
        existingActive.accountEmail !== currentEmail ||
        existingActive.planLabel !== currentPlan
      ) {
        this.repos.cliAccounts.upsertAndActivate({
          id: sameAccount ? existingActive?.id : undefined,
          driver,
          label: (sameAccount ? existingActive?.label : undefined) ?? "Antigravity",
          accountEmail: currentEmail,
          planLabel: currentPlan,
        });
      }
    } else if (supply?.executablePath && cmds.statusArgs) {
      try {
        const res = await this.runner.runCommand(supply.executablePath, cmds.statusArgs, 6000);
        rawStatus = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
        if (isProbeTimeout(res)) {
          // Unknown state: keep whatever is already known instead of flipping to "signed out".
          return this.buildStatus(driver, loggedIn, currentEmail, currentPlan, rawStatus);
        }
        const parsed = this.extractEmailAndPlan(rawStatus);
        const lower = rawStatus.toLowerCase();
        const grokStatus = driver === "grok" ? parseGrokLoginStatus(rawStatus, res.exitCode) : null;
        const devinStatus = driver === "devin" ? parseDevinAuthStatus(rawStatus, res.exitCode) : null;
        const clearlyLoggedOut =
          driver === "codex"
            ? !parseCodexLoginStatus(rawStatus, res.exitCode).loggedIn
            : driver === "grok"
              ? !grokStatus!.loggedIn
              : driver === "devin"
                ? !devinStatus!.loggedIn
                : parsed.jsonLoggedIn === false ||
                  (parsed.jsonLoggedIn !== true &&
                    (res.exitCode !== 0 ||
                      lower.includes("not logged in") ||
                      lower.includes("logged out") ||
                      lower.includes("unauthenticated")));
        loggedIn = !clearlyLoggedOut;
        const effectiveEmail = devinStatus?.email ?? parsed.email;
        const effectivePlan = devinStatus?.plan ?? grokStatus?.authMethod ?? parsed.plan;
        if (effectiveEmail && effectiveEmail !== currentEmail) {
          // Different account than the stored one → don't carry the old account's plan over.
          currentEmail = effectiveEmail;
          currentPlan = null;
        }
        const parsedPlan = formatCliPlanLabel(effectivePlan);
        if (parsedPlan) currentPlan = parsedPlan;

        if (!loggedIn) {
          if (driver === "claude" || driver === "codex" || driver === "grok" || driver === "devin") {
            this.repos.cliAccounts.deactivateAll(driver);
          }
          currentEmail = null;
          currentPlan = null;
        } else if (currentEmail) {
          this.repos.cliAccounts.upsertAndActivate({
            driver,
            label: existingActive?.label ?? `${driver} primary`,
            accountEmail: currentEmail,
            planLabel: currentPlan,
          });
        } else if (driver === "codex" || driver === "grok" || driver === "devin") {
          // CLIs that may sign in without reporting an email still record active sign-in state.
          const defaultLabel = driver === "codex" ? "Codex" : driver === "grok" ? "Grok Build" : "Devin CLI";
          this.repos.cliAccounts.upsertAndActivate({
            id: existingActive?.id,
            driver,
            label: existingActive?.label ?? defaultLabel,
            accountEmail: null,
            planLabel: currentPlan,
          });
        }
      } catch (err) {
        rawStatus = err instanceof Error ? err.message : String(err);
      }
    } else if (supply?.installed && !cmds.statusArgs) {
      // Interactive / API-key CLI without a standalone status command: treat non-empty real model catalog as ready/configured.
      loggedIn = supply.models.length > 0 || Boolean(existingActive);
      rawStatus = loggedIn
        ? `Configured (${supply.models.length} models detected).`
        : supply.installHint ?? `Authenticate via interactive CLI or provider API key.`;
    } else {
      rawStatus = `CLI '${driver}' is not installed on PATH.`;
      loggedIn = false;
    }

    return this.buildStatus(driver, loggedIn, currentEmail, currentPlan, rawStatus);
  }

  private buildStatus(
    driver: CliDriverId,
    loggedIn: boolean,
    currentEmail: string | null,
    currentPlan: string | null,
    rawStatus: string,
  ): CliAccountStatusDTO {
    return {
      driver,
      loggedIn,
      currentEmail,
      currentPlan,
      rawStatus,
      accounts: this.repos.cliAccounts.listByDriver(driver),
    };
  }

  public logout(driver: CliDriverId): Promise<{ driver: CliDriverId; loggedOut: true; message: string }> {
    return this.trackAccountChanges(driver, () => this.runLogout(driver));
  }

  private async runLogout(driver: CliDriverId): Promise<{
    driver: CliDriverId;
    loggedOut: true;
    message: string;
  }> {
    const supply = await this.registry.getDriver(driver);
    const cmds = this.getNativeCommands(driver);
    let cliMsg = "Local active account cleared.";

    if (supply?.executablePath && cmds.logoutArgs.length > 0) {
      try {
        const res = await this.runner.runCommand(supply.executablePath, cmds.logoutArgs, 6000);
        const out = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join(" ");
        if (out) cliMsg = out.slice(0, 300);
      } catch {
        // still deactivate local DB slot
      }
    }

    this.repos.cliAccounts.deactivateAll(driver);
    try {
      this.onAuthSessionChanged?.(driver);
    } catch {
      // non-fatal listener error
    }
    return {
      driver,
      loggedOut: true,
      message: cliMsg,
    };
  }

  public login(input: CliLoginInput): Promise<CliLoginResult> {
    return this.trackAccountChanges(input.driver, () => this.runLogin(input));
  }

  private async runLogin(input: CliLoginInput): Promise<CliLoginResult> {
    const supply = await this.registry.getDriver(input.driver);
    const cmds = this.getNativeCommands(input.driver);

    // Single-active mutual exclusion: if another account is currently active, logout first!
    const currentActive = this.repos.cliAccounts.getActive(input.driver);
    if (currentActive && currentActive.id !== input.accountId) {
      await this.logout(input.driver);
    }

    const command =
      cmds.loginArgs.length > 0
        ? `${supply?.executablePath ?? input.driver} ${cmds.loginArgs.join(" ")}`
        : `${supply?.executablePath ?? input.driver}`;
    let authUrl: string | undefined;
    let message =
      cmds.loginArgs.length > 0
        ? `Triggered official CLI login command: ${command}`
        : `Run \`${input.driver}\` in your terminal to complete interactive sign-in or configure your provider API key.`;

    if (supply?.executablePath && cmds.loginArgs.length > 0) {
      try {
        const res = await this.runner.runCommand(supply.executablePath, cmds.loginArgs, 4000);
        const combined = `${res.stdout}\n${res.stderr}`;
        const urlMatch = combined.match(/https?:\/\/[^\s"'<>]+/);
        if (urlMatch) authUrl = urlMatch[0];
        if (combined.trim()) {
          message = combined.trim().slice(0, 400);
        }
      } catch {
        // interactive login flow may require browser completion by the user
      }
    }

    const existing = input.accountId ? this.repos.cliAccounts.getById(input.accountId) : null;
    const account = this.repos.cliAccounts.upsertAndActivate({
      id: existing?.id ?? input.accountId,
      driver: input.driver,
      label: input.label ?? existing?.label ?? `${input.driver} 账号`,
      accountEmail: input.email ?? existing?.accountEmail ?? null,
      planLabel: existing?.planLabel ?? null,
    });
    try {
      this.onAuthSessionChanged?.(input.driver);
    } catch {
      // non-fatal listener error
    }

    return {
      driver: input.driver,
      started: true,
      account,
      command,
      ...(authUrl ? { authUrl } : {}),
      message,
    };
  }

  /**
   * Strict mutually-exclusive single-active account switch:
   * 1. Anti-high-frequency cooldown guard on Antigravity
   * 2. Always executes official `logout` on current active account FIRST
   * 3. Triggers official native `login` for target account (never pools credentials)
   */
  public async switchAccount(input: {
    driver: CliDriverId;
    accountId: string;
  }): Promise<{
    driver: CliDriverId;
    switched: boolean;
    loggedOutPrevious: boolean;
    account: CliAccountDTO;
    command: string;
    authUrl?: string;
    message: string;
  }> {
    if (input.driver === "antigravity") {
      const now = Date.now();
      if (now - this.lastAntigravitySwitchAt < ANTIGRAVITY_SWITCH_COOLDOWN_MS) {
        throw new AnnaRpcError(
          "CONFLICT",
          "Antigravity 严禁高频自动切号，请稍后再手动切换。",
          JSON_RPC_ERRORS.CONFLICT,
        );
      }
      this.lastAntigravitySwitchAt = now;
    }

    const target = this.repos.cliAccounts.getById(input.accountId);
    if (!target || target.cliDriver !== input.driver) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Account '${input.accountId}' not found for driver '${input.driver}'`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }

    const hadActive = Boolean(this.repos.cliAccounts.getActive(input.driver));
    await this.logout(input.driver);

    const loginRes = await this.login({
      driver: input.driver,
      accountId: target.id,
      label: target.label,
      email: target.accountEmail ?? undefined,
    });

    return {
      driver: input.driver,
      switched: true,
      loggedOutPrevious: hadActive,
      account: loginRes.account,
      command: loginRes.command,
      ...(loginRes.authUrl ? { authUrl: loginRes.authUrl } : {}),
      message: loginRes.message,
    };
  }
}
