import { expect, test } from "nsh/test";
import {
  BOOT_PROVIDERS_MAX_WAIT_MS,
  createAnnaStore,
  LOCAL_USAGE_RETRY_DELAY_MS,
  LOCAL_USAGE_RPC_TIMEOUT_MS,
} from "./annaClient";
import type { AnnaClient } from "./types";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function makeConnectedStubClient(
  callRpcImpl: AnnaClient["callRpc"],
): AnnaClient {
  return {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    connect: async (onState) => {
      onState("connected");
      return "connected";
    },
    disconnect: () => {},
    sendRpc: () => true,
    callRpc: callRpcImpl,
    openInIde: async () => false,
    hookList: () => false,
    hookUpsert: () => false,
    hookDelete: () => false,
    hookToggle: () => false,
    hookTest: () => false,
    scheduleList: () => false,
    scheduleUpsert: () => false,
    scheduleDelete: () => false,
    scheduleToggle: () => false,
    scheduleRunNow: () => false,
    cliAccountStatus: () => false,
    cliLogin: () => false,
    cliLogout: () => false,
    cliSwitchAccount: () => false,
    cliAddAccount: () => false,
  };
}

test("refreshLocalUsage(undefined, false): splits per-driver parallel RPCs with 45s timeout, isolates failures, and retries failed driver once", async () => {
  expect(LOCAL_USAGE_RPC_TIMEOUT_MS).toBe(45_000);
  expect(LOCAL_USAGE_RETRY_DELAY_MS).toBe(30_000);

  const usageCalls: Array<{ driver?: string; force?: boolean; timeoutMs?: number }> = [];
  let agyAttempts = 0;

  const client = makeConnectedStubClient(async (method, params, timeoutMs) => {
    if (method === "system.hello") {
      return {
        daemonVersion: "1.0.0",
        pid: 1234,
        port: 48219,
        currentSeqId: 1,
        syncMode: "full_snapshot",
        snapshot: { projects: [], settings: { providers: [] } },
      } as never;
    }
    if (method === "cli.usage") {
      const p = (params ?? {}) as { driver?: string; force?: boolean };
      usageCalls.push({ driver: p.driver, force: p.force, timeoutMs });
      if (p.driver === "claude") {
        return {
          antigravityUsageQuotaEnabled: true,
          usage: {
            claude: {
              driver: "claude",
              available: true,
              source: "claude_cli_usage",
              fiveHourPct: 12,
              fiveHourSummary: "剩余 88%",
              fiveHourReset: "2h 10m",
              weeklyPct: 24,
              weeklySummary: "剩余 76%",
              weeklyReset: "Dec 19, 9am",
              buckets: [],
              checkedAt: Date.now(),
            },
          },
        } as never;
      }
      if (p.driver === "antigravity") {
        agyAttempts++;
        if (agyAttempts === 1) {
          throw new Error("RPC timeout: cli.usage");
        }
        return {
          antigravityUsageQuotaEnabled: true,
          usage: {
            antigravity: {
              driver: "antigravity",
              available: true,
              source: "agy_cli_usage",
              fiveHourPct: 5,
              fiveHourSummary: "Gemini Models · 剩余 95%",
              fiveHourReset: "4h 50m",
              weeklyPct: 18,
              weeklySummary: "Gemini Models · 剩余 82%",
              weeklyReset: "5d 2h",
              buckets: [],
              checkedAt: Date.now(),
            },
          },
        } as never;
      }
    }
    return {} as never;
  });

  const store = createAnnaStore({
    client,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
    usageRetryDelayMs: 25,
  });

  try {
    store.connectDaemon();
    await tick(15);

    // Boot refreshLocalUsage(undefined, false) must split into parallel per-driver RPCs with 45s timeout
    const initialDrivers = usageCalls.slice(0, 2).map((c) => c.driver).sort();
    expect(initialDrivers).toEqual(["antigravity", "claude"]);
    expect(usageCalls.slice(0, 2).every((c) => c.timeoutMs === 45_000)).toBe(true);
    expect(usageCalls.slice(0, 2).every((c) => c.force === undefined)).toBe(true);

    // Claude succeeded immediately despite Antigravity RPC failure
    expect(store.localUsage().claude?.fiveHourPct).toBe(12);
    expect(store.localUsage().antigravity).toBeUndefined();

    // After lightweight delayed retry, Antigravity recovers automatically (without re-querying Claude)
    await tick(50);
    expect(agyAttempts).toBe(2);
    expect(store.localUsage().antigravity?.fiveHourPct).toBe(5);
    expect(usageCalls.filter((c) => c.driver === "claude").length).toBe(1);
  } finally {
    store.disposeConnection();
  }
});

test("refreshLocalUsage: degraded claude_local_jsonl triggers one retry, while disabled antigravity never retries", async () => {
  let claudeAttempts = 0;
  let agyAttempts = 0;

  const client = makeConnectedStubClient(async (method, params) => {
    if (method === "system.hello") {
      return {
        daemonVersion: "1.0.0",
        pid: 1234,
        port: 48219,
        currentSeqId: 1,
        syncMode: "full_snapshot",
        snapshot: { projects: [], settings: { providers: [] } },
      } as never;
    }
    if (method === "cli.usage") {
      const p = (params ?? {}) as { driver?: string };
      if (p.driver === "claude") {
        claudeAttempts++;
        if (claudeAttempts === 1) {
          return {
            antigravityUsageQuotaEnabled: false,
            usage: {
              claude: {
                driver: "claude",
                available: true,
                source: "claude_local_jsonl",
                fiveHourPct: null,
                fiveHourSummary: "0 tokens",
                fiveHourReset: "滑动 5h 窗口",
                weeklyPct: null,
                weeklySummary: "0 tokens",
                weeklyReset: "滑动 7d 窗口",
                buckets: [],
                checkedAt: Date.now(),
              },
            },
          } as never;
        }
        return {
          antigravityUsageQuotaEnabled: false,
          usage: {
            claude: {
              driver: "claude",
              available: true,
              source: "claude_cli_usage",
              fiveHourPct: 9,
              fiveHourSummary: "剩余 91%",
              fiveHourReset: "3h 10m",
              weeklyPct: 21,
              weeklySummary: "剩余 79%",
              weeklyReset: "Dec 19, 9am",
              buckets: [],
              checkedAt: Date.now(),
            },
          },
        } as never;
      }
      if (p.driver === "antigravity") {
        agyAttempts++;
        return {
          antigravityUsageQuotaEnabled: false,
          usage: {
            antigravity: {
              driver: "antigravity",
              available: false,
              source: "disabled",
              fiveHourPct: null,
              fiveHourSummary: "已关闭 Antigravity 配额查询",
              fiveHourReset: "—",
              weeklyPct: null,
              weeklySummary: "—",
              weeklyReset: "—",
              buckets: [],
              checkedAt: Date.now(),
            },
          },
        } as never;
      }
    }
    return {} as never;
  });

  const store = createAnnaStore({
    client,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
    usageRetryDelayMs: 25,
  });

  try {
    store.connectDaemon();
    await tick(15);
    expect(claudeAttempts).toBe(1);
    expect(store.localUsage().claude?.source).toBe("claude_local_jsonl");

    // Retry fires once for degraded claude_local_jsonl, upgrades to claude_cli_usage; disabled agy never retries
    await tick(55);
    expect(claudeAttempts).toBe(2);
    expect(store.localUsage().claude?.source).toBe("claude_cli_usage");
    expect(store.localUsage().claude?.fiveHourPct).toBe(9);
    expect(agyAttempts).toBe(1);
  } finally {
    store.disposeConnection();
  }
});

test("C-286: Stage 4 has 0ms boot hard wait, and daemon-cached degraded usage stops 30s retry & focus spam", async () => {
  expect(BOOT_PROVIDERS_MAX_WAIT_MS).toBe(0);

  let claudeCalls = 0;
  let agyCalls = 0;
  let resolveClaude!: (v: unknown) => void;
  const claudeDeferred = new Promise((r) => {
    resolveClaude = r;
  });

  const client = makeConnectedStubClient(async (method, params) => {
    if (method === "system.hello") {
      return {
        daemonVersion: "1.0.0",
        pid: 1234,
        port: 48219,
        currentSeqId: 1,
        syncMode: "full_snapshot",
        snapshot: { projects: [], settings: { providers: [] } },
      } as never;
    }
    if (method === "cli.usage") {
      const p = (params ?? {}) as { driver?: string };
      if (p.driver === "claude") {
        claudeCalls++;
        if (claudeCalls === 1) {
          return (await claudeDeferred) as never;
        }
        return {
          antigravityUsageQuotaEnabled: false,
          usage: {
            claude: {
              driver: "claude",
              available: true,
              source: "claude_local_jsonl",
              fiveHourPct: null,
              fiveHourSummary: "0 tokens",
              fiveHourReset: "滑动 5h 窗口",
              weeklyPct: null,
              weeklySummary: "0 tokens",
              weeklyReset: "滑动 7d 窗口",
              buckets: [],
              checkedAt: Date.now(),
              cached: true,
            },
          },
        } as never;
      }
      if (p.driver === "antigravity") {
        agyCalls++;
        return {
          antigravityUsageQuotaEnabled: false,
          usage: {
            antigravity: {
              driver: "antigravity",
              available: false,
              source: "disabled",
              fiveHourPct: null,
              fiveHourSummary: "已关闭",
              fiveHourReset: "—",
              weeklyPct: null,
              weeklySummary: "—",
              weeklyReset: "—",
              buckets: [],
              checkedAt: Date.now(),
              cached: true,
            },
          },
        } as never;
      }
    }
    return {} as never;
  });

  const store = createAnnaStore({
    client,
    demoMode: false,
    usageRetryDelayMs: 25,
  });

  try {
    store.connectDaemon();
    await tick(15);
    // Boot completed immediately (ready=true) EVEN WHILE claude /usage is still pending!
    expect(store.bootProgress().ready).toBe(true);
    expect(store.bootProgress().percent).toBe(100);
    expect(claudeCalls).toBe(1);

    // Resolve claude with daemon-cached degraded fallback
    resolveClaude({
      antigravityUsageQuotaEnabled: false,
      usage: {
        claude: {
          driver: "claude",
          available: true,
          source: "claude_local_jsonl",
          fiveHourPct: null,
          fiveHourSummary: "0 tokens",
          fiveHourReset: "滑动 5h 窗口",
          weeklyPct: null,
          weeklySummary: "0 tokens",
          weeklyReset: "滑动 7d 窗口",
          buckets: [],
          checkedAt: Date.now(),
          cached: true,
        },
      },
    });
    await tick(60);
    // Cached degraded response must NOT trigger 30s retry
    expect(claudeCalls).toBe(1);
    expect(agyCalls).toBe(1);

    // Repeated window focus -> refreshLocalUsageIfStale within TTL must NOT re-spam claude
    await store.refreshLocalUsageIfStale(Date.now());
    expect(claudeCalls).toBe(1);
  } finally {
    store.disposeConnection();
  }
});
