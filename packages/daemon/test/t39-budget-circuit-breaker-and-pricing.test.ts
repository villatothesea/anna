import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { DEFAULT_CLI_PRICING, type AgentTokenUsageDTO, type CliPricingTableDTO } from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";
import { CodexCliDriver } from "../src/harness/codex-driver.ts";
import { OpenCodeCliDriver } from "../src/harness/opencode-driver.ts";
import {
  estimateUsageCostUsd,
  opencodeUsage,
  resolveCliPricing,
  resolveTurnCostUsd,
} from "../src/harness/usage.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T39: Budget circuit-breaker refactor & transparent configurable CLI pricing", () => {
  test("T39.1: usage.ts computes exact input/output/cacheRead/cacheWrite cost with cli:model > cli > default precedence", () => {
    const usage: AgentTokenUsageDTO = {
      inputTokens: 500_000,
      outputTokens: 200_000,
      cacheReadTokens: 1_000_000,
      cacheCreationTokens: 400_000,
      thinkingTokens: 50_000, // subset of outputTokens, must NOT be double-counted
    };

    const customPricing: CliPricingTableDTO = {
      opencode: {
        inputPerMillion: 4.0,
        outputPerMillion: 12.0,
        cacheReadPerMillion: 0.5,
        cacheWritePerMillion: 5.0,
      },
      "opencode:deepseek-r1": {
        inputPerMillion: 0.55,
        outputPerMillion: 2.19,
        cacheReadPerMillion: 0.14,
        cacheWritePerMillion: 0.0,
      },
      "claude:claude-opus-4-6": {
        inputPerMillion: 15.0,
        outputPerMillion: 75.0,
        cacheReadPerMillion: 1.5,
        cacheWritePerMillion: 18.75,
      },
    };

    // 1. CLI-level rate: 0.5*4 + 0.2*12 + 1.0*0.5 + 0.4*5 = 2 + 2.4 + 0.5 + 2 = 6.90
    const cliLevel = estimateUsageCostUsd(usage, {
      cli: "opencode",
      modelId: "other-model",
      pricingTable: customPricing,
    });
    expect(cliLevel).not.toBeNull();
    expect(cliLevel!.matchedKey).toBe("opencode");
    expect(cliLevel!.breakdown.inputUsd).toBeCloseTo(2.0, 8);
    expect(cliLevel!.breakdown.outputUsd).toBeCloseTo(2.4, 8);
    expect(cliLevel!.breakdown.cacheReadUsd).toBeCloseTo(0.5, 8);
    expect(cliLevel!.breakdown.cacheWriteUsd).toBeCloseTo(2.0, 8);
    expect(cliLevel!.costUsd).toBeCloseTo(6.9, 8);

    // 2. cli:model takes precedence over CLI-level rate
    const modelLevel = estimateUsageCostUsd(usage, {
      cli: "opencode",
      modelId: "deepseek-r1",
      pricingTable: customPricing,
    });
    expect(modelLevel).not.toBeNull();
    expect(modelLevel!.matchedKey).toBe("opencode:deepseek-r1");
    // 0.5*0.55 + 0.2*2.19 + 1.0*0.14 + 0 = 0.275 + 0.438 + 0.14 = 0.853
    expect(modelLevel!.costUsd).toBeCloseTo(0.853, 8);

    // 3. Context suffix [1m] strips cleanly to match claude:claude-opus-4-6
    const with1m = resolveCliPricing("claude", "claude-opus-4-6[1m]", customPricing);
    expect(with1m?.key).toBe("claude:claude-opus-4-6");
    expect(with1m?.pricing.inputPerMillion).toBe(15.0);

    // 4. Falls back to DEFAULT_CLI_PRICING when not overridden
    const fallbackCodex = resolveCliPricing("codex", "gpt-5.3-codex", customPricing);
    expect(fallbackCodex?.key).toBe("codex");
    expect(fallbackCodex?.pricing).toEqual(DEFAULT_CLI_PRICING.codex);

    // 5. resolveTurnCostUsd prioritizes user cliPricing * usage over reportedCostUsd (even if user sets $0)
    const zeroPricing: CliPricingTableDTO = {
      claude: {
        inputPerMillion: 0,
        outputPerMillion: 0,
        cacheReadPerMillion: 0,
        cacheWritePerMillion: 0,
      },
    };
    expect(
      resolveTurnCostUsd({
        cli: "claude",
        modelId: "claude-opus-4-6",
        usage,
        reportedCostUsd: 7.46,
        pricingTable: zeroPricing,
      }),
    ).toBe(0);

    // 6. Falls back to reportedCostUsd when usage is null
    expect(
      resolveTurnCostUsd({
        cli: "opencode",
        usage: null,
        reportedCostUsd: 1.23,
        pricingTable: customPricing,
      }),
    ).toBeCloseTo(1.23, 8);
  });

  test("T39.2: CodexCliDriver & OpenCodeCliDriver parse usage and respect user cliPricing", () => {
    const tmp = createTempDir("anna-t39-drv-");
    const logPath = join(tmp, "raw.jsonl");

    // Codex separates cached_input_tokens from input_tokens and prices via cliPricing
    const codex = new CodexCliDriver();
    const codexCosts: number[] = [];
    const parsedCodexUsages: Array<AgentTokenUsageDTO | null> = [];
    codex.parseCodexLine(
      JSON.stringify({
        type: "turn.completed",
        usage: {
          input_tokens: 1_000_000,
          cached_input_tokens: 800_000, // => non-cached input = 200_000
          output_tokens: 100_000,
        },
      }),
      {
        rawLogPath: logPath,
        modelId: "gpt-5.3-codex",
        cliPricing: {
          "codex:gpt-5.3-codex": {
            inputPerMillion: 10.0,
            outputPerMillion: 20.0,
            cacheReadPerMillion: 1.0,
            cacheWritePerMillion: 0.0,
          },
        },
        onEvent: () => {},
      },
      {
        onSession: () => {},
        onText: () => {},
        onCost: (c) => codexCosts.push(c),
        onUsage: (u) => {
          parsedCodexUsages.push(u);
        },
      },
    );
    expect(parsedCodexUsages[0]).toEqual({
      inputTokens: 200_000,
      cacheCreationTokens: null,
      cacheReadTokens: 800_000,
      outputTokens: 100_000,
      thinkingTokens: null,
    });
    // 0.2*10 + 0.1*20 + 0.8*1 = 2 + 2 + 0.8 = 4.80
    expect(codexCosts).toHaveLength(1);
    expect(codexCosts[0]).toBeCloseTo(4.8, 8);

    // OpenCode step_finish extracts part.tokens via opencodeUsage
    const oc = new OpenCodeCliDriver();
    const parsedOcUsages: Array<AgentTokenUsageDTO | null> = [];
    oc.parseOpenCodeLine(
      JSON.stringify({
        type: "step_finish",
        part: {
          cost: 0.42,
          tokens: {
            input: 120_000,
            output: 30_000,
            reasoning: 5_000,
            cache: { read: 60_000, write: 10_000 },
          },
        },
      }),
      { rawLogPath: logPath, onEvent: () => {} },
      {
        onSession: () => {},
        onDelta: () => {},
        onCost: () => {},
        onUsage: (u) => {
          parsedOcUsages.push(u);
        },
      },
    );
    expect(parsedOcUsages[0]).toEqual({
      inputTokens: 120_000,
      outputTokens: 30_000,
      cacheReadTokens: 60_000,
      cacheCreationTokens: 10_000,
      thinkingTokens: 5_000,
    });
    expect(opencodeUsage(null)).toBeNull();
  });

  test("T39.3: Default OFF — budgetControlEnabled=false never records budget spend, never trips, never emits budget_fuse", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async (req) => ({
        text: `done (${req.cli})`,
        externalSid: `sid-${req.cli}`,
        costUsd: 7.46,
        exitCode: 0,
        aborted: false,
        usage: {
          inputTokens: 1_000_000,
          outputTokens: 500_000,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          thinkingTokens: null,
        },
      }),
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // Defaults: budgetControlEnabled = false, budgetCliDrivers = [], cliPricing populated
      const initial = await client.call("settings.get", {});
      expect(initial.settings.budgetControlEnabled).toBe(false);
      expect(initial.settings.budgetCliDrivers).toEqual([]);
      expect(initial.settings.globalBudgetLimitUsd).toBe(25);
      expect(initial.settings.globalBudgetUsd).toBe(25);
      expect(initial.settings.cliPricing.claude).toEqual(DEFAULT_CLI_PRICING.claude);
      expect(initial.settings.cliPricing.opencode).toEqual(DEFAULT_CLI_PRICING.opencode);

      const repoDir = await createTestGitRepo(env.tempRoot, "sub-cli-repo");
      const created = await client.call("project.create", {
        name: "Claude Max Project",
        rootPath: repoDir,
        orchestratorCli: "claude",
        budgetLimitUsd: 5.0,
      });
      expect(created.project.costBudgetUsd).toBe(5.0);
      expect(created.project.budgetLimitUsd).toBe(5.0);

      // Run a Claude Worker turn whose token cost (~$10.50) and reported cost ($7.46) both exceed $5.00
      const { subAgent: claudeWorker } = await client.call("subagent.spawn", {
        projectId: created.project.id,
        taskTitle: "Run heavy Claude task",
        cliDriver: "claude",
        autoStart: true,
      });
      await waitUntil(
        () =>
          env.daemon.repos.messages
            .listHistory({ channel: "sub_agent", subAgentId: claudeWorker.id })
            .messages.some((m) => m.senderKind === "worker" && m.contentMd.includes("done (claude)")) &&
          !env.daemon.commandBus.isConversationBusy(`subagent:${claudeWorker.id}`),
        5000,
      );

      // Zero budget_fuse decision cards, zero budget spend recorded
      const pending = env.daemon.repos.decisions.listPending(created.project.id);
      expect(pending.filter((d) => d.sourceKind === "budget_fuse")).toHaveLength(0);
      expect(env.daemon.repos.projects.getById(created.project.id)!.costSpentUsd).toBe(0);

      // Even if legacy DB already had cost_spent_usd > cost_budget_usd, disabled budget control NEVER blocks
      env.daemon.repos.projects.addCost(created.project.id, 99.0);
      expect(() => env.daemon.breaker.assertNotTripped(created.project.id, "claude")).not.toThrow();
      const secondSend = await client.call("chat.send", {
        channel: "sub_agent",
        subAgentId: claudeWorker.id,
        text: "Second turn still allowed when budgetControlEnabled=false",
      });
      expect(secondSend.turnId).toBeTruthy();

      // Emergency manual kill switch (toggleBreaker) still works independently
      await client.call("system.toggleBreaker", { active: true });
      let breakerErr: unknown = null;
      try {
        await client.call("chat.send", {
          channel: "anna",
          text: "Blocked by emergency breaker",
        });
      } catch (err) {
        breakerErr = err;
      }
      expect(String(breakerErr)).toMatch(/Global circuit breaker is active/);
      await client.call("system.toggleBreaker", { active: false });

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T39.4: CLI-scoped enforcement — only selected budgetCliDrivers count toward budget & trip fuse; subscription CLIs never tripped", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async (req) => ({
        text: `reply from ${req.cli}`,
        externalSid: `sid-${req.cli}`,
        costUsd: 0,
        exitCode: 0,
        aborted: false,
        usage: {
          inputTokens: 500_000,
          outputTokens: 100_000,
          cacheReadTokens: 200_000,
          cacheCreationTokens: 100_000,
          thinkingTokens: null,
        },
      }),
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // Enable budget control ONLY for opencode, with custom transparent pricing & manual threshold
      // Expected opencode cost per turn: 0.5*4 + 0.1*20 + 0.2*1 + 0.1*5 = 2.0 + 2.0 + 0.2 + 0.5 = $4.70
      await client.call("settings.update", {
        budgetControlEnabled: true,
        budgetCliDrivers: ["opencode"],
        globalBudgetLimitUsd: 12.5,
        cliPricing: {
          opencode: {
            inputPerMillion: 4.0,
            outputPerMillion: 20.0,
            cacheReadPerMillion: 1.0,
            cacheWritePerMillion: 5.0,
          },
        },
      });

      const claudeRepo = await createTestGitRepo(env.tempRoot, "claude-proj");
      const ocRepo = await createTestGitRepo(env.tempRoot, "opencode-proj");

      const claudeProj = await client.call("project.create", {
        name: "Subscription Claude",
        rootPath: claudeRepo,
        orchestratorCli: "claude",
        budgetLimitUsd: 1.5,
      });
      const ocProj = await client.call("project.create", {
        name: "PayGo OpenCode",
        rootPath: ocRepo,
        orchestratorCli: "opencode",
        budgetLimitUsd: 4.5, // manual non-preset threshold
      });

      // 1. Claude Worker turn runs: NOT in budgetCliDrivers => NOT counted, NOT tripped
      const { subAgent: claudeWorker } = await client.call("subagent.spawn", {
        projectId: claudeProj.project.id,
        taskTitle: "Claude task",
        cliDriver: "claude",
        autoStart: true,
      });
      await waitUntil(
        () =>
          env.daemon.repos.messages
            .listHistory({ channel: "sub_agent", subAgentId: claudeWorker.id })
            .messages.some((m) => m.senderKind === "worker"),
        5000,
      );
      expect(env.daemon.repos.projects.getById(claudeProj.project.id)!.costSpentUsd).toBe(0);
      expect(
        env.daemon.repos.decisions
          .listPending(claudeProj.project.id)
          .filter((d) => d.sourceKind === "budget_fuse"),
      ).toHaveLength(0);

      // 2. OpenCode Worker turn runs: IS in budgetCliDrivers => exact $4.70 counted.
      // Per-project budget limits are permanently abolished: even though $4.70 >= $4.50,
      // NO per-project budget_fuse card or BUDGET_EXCEEDED error is ever triggered!
      const { subAgent: ocWorker } = await client.call("subagent.spawn", {
        projectId: ocProj.project.id,
        taskTitle: "OpenCode task",
        cliDriver: "opencode",
        autoStart: true,
      });
      await waitUntil(
        () =>
          env.daemon.repos.messages
            .listHistory({ channel: "sub_agent", subAgentId: ocWorker.id })
            .messages.some((m) => m.senderKind === "worker"),
        5000,
      );

      const ocAfter = env.daemon.repos.projects.getById(ocProj.project.id)!;
      expect(ocAfter.costSpentUsd).toBeCloseTo(4.7, 6);
      expect(
        env.daemon.repos.decisions
          .listPending(ocProj.project.id)
          .filter((d) => d.sourceKind === "budget_fuse"),
      ).toHaveLength(0);
      expect(() => env.daemon.breaker.assertNotTripped(ocProj.project.id, "opencode")).not.toThrow();

      // Claude worker is STILL completely unblocked
      const claudeAgain = await client.call("chat.send", {
        channel: "sub_agent",
        subAgentId: claudeWorker.id,
        text: "Claude still works",
      });
      expect(claudeAgain.turnId).toBeTruthy();

      // 3. Manual update via project.update still accepts legacy budgetLimitUsd cleanly (including 0)
      const updated = await client.call("project.update", {
        projectId: ocProj.project.id,
        budgetLimitUsd: 13.75,
      });
      expect(updated.project.costBudgetUsd).toBeCloseTo(13.75, 6);
      expect(updated.project.budgetLimitUsd).toBeCloseTo(13.75, 6);

      // 4. Global budget limit check: lower globalBudgetLimitUsd below next spend ($9.40) and trigger global fuse
      await client.call("settings.update", {
        globalBudgetLimitUsd: 8.5,
      });
      // Run another OpenCode Worker turn (+$4.70 => total $9.40 >= $8.50 global limit)
      await client.call("chat.send", {
        channel: "sub_agent",
        subAgentId: ocWorker.id,
        text: "OpenCode global fuse turn",
      });
      await waitUntil(
        () =>
          env.daemon.repos.decisions
            .listPending(ocProj.project.id)
            .some((d) => d.sourceKind === "budget_fuse" && d.category === "全局预算熔断"),
        5000,
      );
      expect(() => env.daemon.breaker.assertNotTripped(ocProj.project.id, "opencode")).toThrow(
        /Global budget limit reached/,
      );
      // Claude STILL unaffected by global budget limit
      expect(() => env.daemon.breaker.assertNotTripped(claudeProj.project.id, "claude")).not.toThrow();

      // Resolving global budget fuse (+$5.00) raises globalBudgetLimitUsd to $13.50 and unblocks OpenCode
      const globalFuse = env.daemon.repos.decisions
        .listPending(ocProj.project.id)
        .find((d) => d.sourceKind === "budget_fuse" && d.category === "全局预算熔断")!;
      await client.call("decision.resolve", {
        decisionId: globalFuse.id,
        optionId: "raise_global_budget_5",
        resolvedFromChannel: "anna",
      });
      const afterGlobalRaise = await client.call("settings.get", {});
      expect(afterGlobalRaise.settings.globalBudgetLimitUsd).toBeCloseTo(13.5, 6);
      expect(() => env.daemon.breaker.assertNotTripped(ocProj.project.id, "opencode")).not.toThrow();

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T39.5: settings.get / settings.update persist budget & cliPricing across daemon restart and broadcast settings.updated", async () => {
    const tempRoot = createTempDir("anna-t39-persist-");
    const annaHome = join(tempRoot, ".anna");

    const daemon1 = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    const info1 = daemon1.start();

    try {
      const client1 = await TestWsClient.connect(info1.wsUrl, info1.token);

      const updatedRes = await client1.call("settings.update", {
        budgetControlEnabled: true,
        budgetCliDrivers: ["opencode", "codex", "opencode"], // duplicate should deduplicate
        globalBudgetLimitUsd: 33.45,
        defaultProjectBudgetUsd: 7.25,
        cliPricing: {
          opencode: {
            inputPerMillion: 2.2,
            outputPerMillion: 8.8,
            cacheReadPerMillion: 0.22,
            cacheWritePerMillion: 2.75,
          },
          "opencode:custom-v2": {
            inputPerMillion: 0.8,
            outputPerMillion: 3.2,
            cacheReadPerMillion: 0.1,
            cacheWritePerMillion: 0.0,
          },
        },
      });

      expect(updatedRes.settings.budgetControlEnabled).toBe(true);
      expect(updatedRes.settings.budgetCliDrivers).toEqual(["opencode", "codex"]);
      expect(updatedRes.settings.globalBudgetLimitUsd).toBeCloseTo(33.45, 6);
      expect(updatedRes.settings.globalBudgetUsd).toBeCloseTo(33.45, 6);
      expect(updatedRes.settings.defaultProjectBudgetUsd).toBeCloseTo(7.25, 6);
      expect(updatedRes.settings.cliPricing.opencode).toEqual({
        inputPerMillion: 2.2,
        outputPerMillion: 8.8,
        cacheReadPerMillion: 0.22,
        cacheWritePerMillion: 2.75,
      });
      expect(updatedRes.settings.cliPricing["opencode:custom-v2"]).toEqual({
        inputPerMillion: 0.8,
        outputPerMillion: 3.2,
        cacheReadPerMillion: 0.1,
        cacheWritePerMillion: 0.0,
      });
      // Other CLI defaults remain intact
      expect(updatedRes.settings.cliPricing.claude).toEqual(DEFAULT_CLI_PRICING.claude);

      // Verify settings.updated broadcast reached the WS client
      await waitUntil(
        () =>
          client1.events.some(
            (e) =>
              e.type === "settings.updated" &&
              e.payload.settings.globalBudgetLimitUsd === 33.45 &&
              e.payload.settings.budgetControlEnabled === true,
          ),
        3000,
      );

      // Rejects invalid non-positive budget thresholds
      await expect(
        client1.call("settings.update", { globalBudgetLimitUsd: 0 }),
      ).rejects.toThrow();
      await expect(
        client1.call("settings.update", { globalBudgetLimitUsd: -10 }),
      ).rejects.toThrow();

      await client1.close();
      await daemon1.stop();

      // Reopen daemon on same SQLite DB and verify persistence
      const daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
      });
      const info2 = daemon2.start();
      try {
        const client2 = await TestWsClient.connect(info2.wsUrl, info2.token);

        const reloaded = await client2.call("settings.get", {});
        expect(reloaded.settings.budgetControlEnabled).toBe(true);
        expect(reloaded.settings.budgetCliDrivers).toEqual(["opencode", "codex"]);
        expect(reloaded.settings.globalBudgetLimitUsd).toBeCloseTo(33.45, 6);
        expect(reloaded.settings.globalBudgetUsd).toBeCloseTo(33.45, 6);
        expect(reloaded.settings.defaultProjectBudgetUsd).toBeCloseTo(7.25, 6);
        expect(reloaded.settings.cliPricing.opencode).toEqual({
          inputPerMillion: 2.2,
          outputPerMillion: 8.8,
          cacheReadPerMillion: 0.22,
          cacheWritePerMillion: 2.75,
        });
        expect(reloaded.settings.cliPricing["opencode:custom-v2"]).toEqual({
          inputPerMillion: 0.8,
          outputPerMillion: 3.2,
          cacheReadPerMillion: 0.1,
          cacheWritePerMillion: 0.0,
        });

        // Passing null removes a custom cli:model override while preserving other custom entries
        const afterDelete = await client2.call("settings.update", {
          cliPricing: {
            "opencode:custom-v2": null,
          },
        });
        expect(afterDelete.settings.cliPricing["opencode:custom-v2"]).toBeUndefined();
        expect(afterDelete.settings.cliPricing.opencode.inputPerMillion).toBe(2.2);

        await client2.close();
      } finally {
        await daemon2.stop();
      }
    } finally {
      await daemon1.stop().catch(() => {});
    }
  });
});
