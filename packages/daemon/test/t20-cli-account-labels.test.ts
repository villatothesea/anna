import { describe, expect, test } from "bun:test";
import type { CliAccountDTO, CliDriverId, CliSupplyItemDTO } from "@anna/shared";
import {
  formatCliPlanLabel,
  isLegacyPlaceholderEmail,
  isProbeTimeout,
  LEGACY_AGY_PLACEHOLDER_EMAIL,
  parseAgyLoginStatus,
  parseCodexLoginStatus,
} from "../src/cli-supply/cli-account-labels.ts";
import { CliAccountService } from "../src/cli-supply/cli-account-service.ts";
import { parseAcpSessionCatalog, type CliSupplyRegistry } from "../src/cli-supply/registry.ts";
import type { Repositories } from "../src/db/repos/index.ts";

/** Minimal in-memory stand-in for CliAccountRepo (only the methods the service uses). */
function createFakeAccountRepo(seed: CliAccountDTO[] = []) {
  const rows = [...seed];
  let n = 0;
  return {
    rows,
    getActive: (d: CliDriverId) => rows.find((r) => r.cliDriver === d && r.isActive) ?? null,
    getById: (id: string) => rows.find((r) => r.id === id) ?? null,
    listByDriver: (d: CliDriverId) => rows.filter((r) => r.cliDriver === d),
    remove(id: string) {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx >= 0) rows.splice(idx, 1);
      return idx >= 0;
    },
    deactivateAll(d: CliDriverId) {
      for (const r of rows) if (r.cliDriver === d) r.isActive = false;
      return true;
    },
    upsertAndActivate(input: {
      id?: string;
      driver: CliDriverId;
      label: string;
      accountEmail?: string | null;
      planLabel?: string | null;
    }): CliAccountDTO {
      for (const r of rows) if (r.cliDriver === input.driver) r.isActive = false;
      const existing =
        (input.id ? rows.find((r) => r.id === input.id) : undefined) ??
        (input.accountEmail
          ? rows.find((r) => r.cliDriver === input.driver && r.accountEmail === input.accountEmail)
          : undefined);
      if (existing) {
        existing.label = input.label || existing.label;
        if (input.accountEmail !== undefined) existing.accountEmail = input.accountEmail;
        if (input.planLabel !== undefined) existing.planLabel = input.planLabel;
        existing.isActive = true;
        return existing;
      }
      const row: CliAccountDTO = {
        id: input.id ?? `acct-${++n}`,
        cliDriver: input.driver,
        label: input.label,
        accountEmail: input.accountEmail ?? null,
        planLabel: input.planLabel ?? null,
        isActive: true,
        lastLoginAt: Date.now(),
        createdAt: Date.now(),
      };
      rows.push(row);
      return row;
    },
  };
}

function createService(opts: {
  seed?: CliAccountDTO[];
  tierName?: string | null;
  runner?: (args: string[]) => { exitCode: number; stdout: string; stderr: string };
}) {
  const repo = createFakeAccountRepo(opts.seed);
  const spawned: string[][] = [];
  const registry = {
    async getDriver(id: CliDriverId) {
      return {
        id,
        installed: true,
        ready: true,
        executablePath: `C:/fake/${id}.exe`,
        version: "1.0.0",
      } as unknown as CliSupplyItemDTO;
    },
    getAntigravityTierName: () => opts.tierName ?? null,
  } as unknown as CliSupplyRegistry;
  const svc = new CliAccountService({ cliAccounts: repo } as unknown as Repositories, registry, {
    async runCommand(_exe, args) {
      spawned.push(args);
      return opts.runner ? opts.runner(args) : { exitCode: 0, stdout: "", stderr: "" };
    },
  });
  return { svc, repo, spawned };
}

describe("T20: CLI account labels (email + subscription tier)", () => {
  test("formatCliPlanLabel maps Claude plan ids to human labels", () => {
    expect(formatCliPlanLabel("max_5x")).toBe("Max 5x");
    expect(formatCliPlanLabel("max_20x")).toBe("Max 20x");
    expect(formatCliPlanLabel("default_claude_max_20x")).toBe("Max 20x");
    expect(formatCliPlanLabel("pro")).toBe("Pro");
    expect(formatCliPlanLabel("max")).toBe("Max");
    expect(formatCliPlanLabel("free")).toBe("Free");
    expect(formatCliPlanLabel("team")).toBe("Team");
    expect(formatCliPlanLabel("enterprise")).toBe("Enterprise");
    expect(formatCliPlanLabel("Max)")).toBe("Max");
    // Already human labels (Antigravity ACP tier) pass through
    expect(formatCliPlanLabel("Google AI Ultra")).toBe("Google AI Ultra");
    expect(formatCliPlanLabel("  ")).toBeNull();
    expect(formatCliPlanLabel(null)).toBeNull();
    expect(formatCliPlanLabel(undefined)).toBeNull();
  });

  test("parseCodexLoginStatus reads only the official status line (no key kept)", () => {
    expect(parseCodexLoginStatus("Logged in using ChatGPT", 0)).toEqual({
      loggedIn: true,
      authMethod: "ChatGPT",
    });
    expect(parseCodexLoginStatus("Logged in using an API key - sk-proj-***abcd", 0)).toEqual({
      loggedIn: true,
      authMethod: "API key",
    });
    expect(parseCodexLoginStatus("Not logged in", 1).loggedIn).toBe(false);
    expect(
      parseCodexLoginStatus("Error checking login status: expected value at line 1 column 1", 1).loggedIn,
    ).toBe(false);
  });

  test("isProbeTimeout / isLegacyPlaceholderEmail", () => {
    expect(isProbeTimeout({ exitCode: 124, stderr: "Timed out after 6000ms\n" })).toBe(true);
    expect(isProbeTimeout({ exitCode: 1, stderr: "Timed out after 6000ms" })).toBe(false);
    expect(isLegacyPlaceholderEmail(LEGACY_AGY_PLACEHOLDER_EMAIL)).toBe(true);
    expect(isLegacyPlaceholderEmail("a@b.co")).toBe(false);
    expect(isLegacyPlaceholderEmail(null)).toBe(false);
  });

  test("ACP session/new tier is parsed from _meta.antigravity.tier.name", () => {
    const parsed = parseAcpSessionCatalog({
      models: { availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }] },
      _meta: { antigravity: { tier: { name: "Google AI Ultra", id: "g1-ultra-tier" } } },
    });
    expect(parsed?.tierName).toBe("Google AI Ultra");
  });

  test("claude auth status JSON → real email + mapped tier persisted on the active slot", async () => {
    const { svc, repo } = createService({
      runner: () => ({
        exitCode: 0,
        stdout: JSON.stringify({
          loggedIn: true,
          authMethod: "claude.ai",
          email: "dev@example.com",
          subscriptionType: "max",
          planTier: "max_5x",
        }),
        stderr: "",
      }),
    });
    const st = await svc.accountStatus("claude");
    expect(st.loggedIn).toBe(true);
    expect(st.currentEmail).toBe("dev@example.com");
    expect(st.currentPlan).toBe("Max 5x");
    const active = repo.getActive("claude");
    expect(active?.accountEmail).toBe("dev@example.com");
    expect(active?.planLabel).toBe("Max 5x");
  });

  test("claude signed out → active slot deactivated; timeout keeps previous state", async () => {
    const seed: CliAccountDTO = {
      id: "acct-old",
      cliDriver: "claude",
      label: "primary",
      accountEmail: "dev@example.com",
      planLabel: "max_5x",
      isActive: true,
      lastLoginAt: 1,
      createdAt: 1,
    };
    const timedOut = createService({
      seed: [{ ...seed }],
      runner: () => ({ exitCode: 124, stdout: "", stderr: "Timed out after 6000ms\n" }),
    });
    const st1 = await timedOut.svc.accountStatus("claude");
    expect(st1.loggedIn).toBe(true);
    expect(st1.currentPlan).toBe("Max 5x");
    expect(timedOut.repo.getActive("claude")?.id).toBe("acct-old");

    const signedOut = createService({
      seed: [{ ...seed }],
      runner: () => ({ exitCode: 1, stdout: JSON.stringify({ loggedIn: false }), stderr: "" }),
    });
    const st2 = await signedOut.svc.accountStatus("claude");
    expect(st2.loggedIn).toBe(false);
    expect(st2.currentEmail).toBeNull();
    expect(signedOut.repo.getActive("claude")).toBeNull();
  });

  test("codex signed in without email still records an active slot (no fake email)", async () => {
    const { svc, repo } = createService({
      runner: () => ({ exitCode: 0, stdout: "", stderr: "Logged in using ChatGPT" }),
    });
    const st = await svc.accountStatus("codex");
    expect(st.loggedIn).toBe(true);
    expect(st.currentEmail).toBeNull();
    expect(repo.getActive("codex")?.accountEmail).toBeNull();
  });

  test("parseAgyLoginStatus reads the official `agy login --status` line", () => {
    expect(parseAgyLoginStatus("Signed in as dev@example.com (Google OAuth).\n", 0)).toEqual({
      loggedIn: true,
      email: "dev@example.com",
      authMethod: "Google OAuth",
    });
    expect(parseAgyLoginStatus("Signed in as first.last+x@corp.example.co.uk.", 0)).toEqual({
      loggedIn: true,
      email: "first.last+x@corp.example.co.uk",
      authMethod: null,
    });
    expect(parseAgyLoginStatus("Not signed in. Run `agy login` to sign in.", 1).loggedIn).toBe(false);
    expect(parseAgyLoginStatus("Signed in as dev@example.com (Google OAuth).", 1).loggedIn).toBe(false);
    expect(parseAgyLoginStatus("", 1)).toEqual({ loggedIn: false, email: null, authMethod: null });
  });

  test("antigravity: `agy login --status` email merged with ACP tier; legacy placeholder dropped", async () => {
    const legacy: CliAccountDTO = {
      id: "acct-legacy",
      cliDriver: "antigravity",
      label: "Antigravity Native CLI",
      accountEmail: LEGACY_AGY_PLACEHOLDER_EMAIL,
      planLabel: "agy 1.0.0",
      isActive: true,
      lastLoginAt: 1,
      createdAt: 1,
    };
    const signedIn = createService({
      seed: [{ ...legacy }],
      tierName: "Google AI Ultra",
      runner: () => ({ exitCode: 0, stdout: "Signed in as dev@example.com (Google OAuth).\n", stderr: "" }),
    });
    const st = await signedIn.svc.accountStatus("antigravity");
    expect(signedIn.spawned).toEqual([["login", "--status"]]);
    expect(st.loggedIn).toBe(true);
    expect(st.currentEmail).toBe("dev@example.com");
    expect(st.currentPlan).toBe("Google AI Ultra");
    expect(st.accounts.some((a) => a.accountEmail === LEGACY_AGY_PLACEHOLDER_EMAIL)).toBe(false);
    const active = signedIn.repo.getActive("antigravity");
    expect(active?.accountEmail).toBe("dev@example.com");
    expect(active?.planLabel).toBe("Google AI Ultra");

    // Tier not cached yet (no ACP session so far): email still shown, tier omitted
    const noTier = createService({
      tierName: null,
      runner: () => ({ exitCode: 0, stdout: "Signed in as dev@example.com (Google OAuth).", stderr: "" }),
    });
    const st2 = await noTier.svc.accountStatus("antigravity");
    expect(st2.loggedIn).toBe(true);
    expect(st2.currentEmail).toBe("dev@example.com");
    expect(st2.currentPlan).toBeNull();

    // Signed out (exit 1) → active slot deactivated even if a tier is cached
    const signedOut = createService({
      seed: [{ ...legacy, id: "acct-1", accountEmail: "dev@example.com", planLabel: "Google AI Ultra" }],
      tierName: "Google AI Ultra",
      runner: () => ({ exitCode: 1, stdout: "Not signed in.", stderr: "" }),
    });
    const st3 = await signedOut.svc.accountStatus("antigravity");
    expect(st3.loggedIn).toBe(false);
    expect(st3.currentEmail).toBeNull();
    expect(signedOut.repo.getActive("antigravity")).toBeNull();

    // Probe timeout → unknown; cached ACP tier keeps it signed in with the stored email
    const timedOut = createService({
      seed: [{ ...legacy, id: "acct-1", accountEmail: "dev@example.com", planLabel: "Google AI Ultra" }],
      tierName: "Google AI Ultra",
      runner: () => ({ exitCode: 124, stdout: "", stderr: "Timed out after 6000ms\n" }),
    });
    const st4 = await timedOut.svc.accountStatus("antigravity");
    expect(st4.loggedIn).toBe(true);
    expect(st4.currentEmail).toBe("dev@example.com");
    expect(st4.currentPlan).toBe("Google AI Ultra");
  });

  test("stale tier-only agy row gets the email; change is broadcast once; concurrent probes coalesce", async () => {
    // Row written by an older daemon build: active, tier only, no email.
    const stale: CliAccountDTO = {
      id: "acct-agy",
      cliDriver: "antigravity",
      label: "Antigravity",
      accountEmail: null,
      planLabel: "Google AI Ultra",
      isActive: true,
      lastLoginAt: 1,
      createdAt: 1,
    };
    const { svc, repo, spawned } = createService({
      seed: [{ ...stale }],
      tierName: "Google AI Ultra",
      runner: () => ({ exitCode: 0, stdout: "Signed in as dev@example.com (Google OAuth).", stderr: "" }),
    });
    const changes: Array<{ driver: CliDriverId; emails: Array<string | null> }> = [];
    svc.setOnAccountsChanged((driver, accounts) =>
      changes.push({ driver, emails: accounts.filter((a) => a.isActive).map((a) => a.accountEmail) }),
    );

    const [a, b] = await Promise.all([svc.accountStatus("antigravity"), svc.accountStatus("antigravity")]);
    expect(spawned).toEqual([["login", "--status"]]); // one spawn for two concurrent callers
    expect(a.currentEmail).toBe("dev@example.com");
    expect(b).toBe(a);
    expect(repo.getActive("antigravity")?.id).toBe("acct-agy"); // same row updated in place
    expect(repo.getActive("antigravity")?.accountEmail).toBe("dev@example.com");
    expect(changes).toEqual([{ driver: "antigravity", emails: ["dev@example.com"] }]);

    // Unchanged on the next probe -> no further broadcast
    await svc.accountStatus("antigravity");
    expect(spawned.length).toBe(2);
    expect(changes.length).toBe(1);
  });
});
