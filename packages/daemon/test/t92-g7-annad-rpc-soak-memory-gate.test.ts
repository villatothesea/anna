/**
 * G7 · `annad` long-running RPC soak & payload gate (docs/DECISIONS.md memory red line).
 *
 * - `audit.list(500)` wire size: compact projection ≤ 120 KB, default summary ≥ 5x smaller than the
 *   legacy full rows (which carried every tool args / result blob).
 * - 100 rounds of `system.hello` (full snapshot) + `audit.list(500)` + live trace writes, then
 *   `Bun.gc(true)` — and NEVER `K32EmptyWorkingSet` — must keep real committed memory flat:
 *   `ΔPriv` (Win32 `PrivateUsage`) ≤ +15 MiB. Working set (`WS` / rss) is reported only for context.
 */
import { describe, expect, test } from "bun:test";
import { decodeAuditListCompact, type AgentTraceScopeDTO } from "@anna/shared";
import { readProcessMemoryCounters } from "../src/utils/win32-memory.ts";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

const MiB = 1024 * 1024;
const AUDIT_LIST_COMPACT_MAX_BYTES = 120 * 1024;
const SOAK_ROUNDS = 100;
const WARMUP_ROUNDS = 50;
const SAMPLE_EVERY = 10;
const SOAK_PRIV_DELTA_MAX_BYTES = 15 * MiB;

const SCOPES: AgentTraceScopeDTO[] = [
  { kind: "anna", id: "anna", name: "ANNA", projectId: null },
  ...["BE-OPUS", "PERF-OPUS", "QA-WORKER"].map((code, i) => ({
    kind: "subagent" as const,
    id: `sa_01a283ac-0397-727a-9ca3-7ec9d0fcb8a${i}`,
    name: code,
    projectId: "proj_01a1f2e3-4567-7890-abcd-ef0123456789",
  })),
];

let turnSeq = 0;
/** Writes one realistic turn through the live trace path (persist + `chat.trace` broadcast). */
function writeTraceTurn(
  traceService: Awaited<ReturnType<typeof createTestDaemon>>["daemon"]["traceService"],
  steps: number,
): void {
  turnSeq += 1;
  const scope = SCOPES[turnSeq % SCOPES.length]!;
  const turn = traceService.startTurn({
    turnId: `turn_01a283af-4bf8-76ba-82be-${String(turnSeq).padStart(12, "0")}`,
    scope,
    cli: "antigravity",
    modelId: "gemini-4-neon",
  });
  const now = Date.now();
  for (let i = 0; i < steps; i++) {
    if (i % 4 === 0) {
      turn.record({
        id: `thought_${turnSeq}_${i}`,
        ts: now + i,
        kind: "thought",
        title: "Thinking",
        detail: `Analyzing the audit ledger payload for round ${turnSeq}. `.repeat(60),
      });
    } else {
      turn.record({
        id: `call_${turnSeq}_${i}_13552999866975796848`,
        ts: now + i,
        kind: "tool",
        title: `foreach ($n in @(2790,2791,2792,2793)) { $j = Get-Content -Raw -Encoding UTF8 "C:\\Users\\dev\\.cache\\${turnSeq}_${i}" }`,
        toolName: "run_command",
        args: JSON.stringify({ command: "rg -n audit packages/daemon/src".repeat(40) }),
        result: `line ${turnSeq}:${i} matched audit.list `.repeat(150),
        status: "ok",
        durationMs: 40 + i,
      });
    }
  }
  turn.end("ok");
}

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

describe("T92: G7 annad audit.list payload & RPC soak memory gate", () => {
  test("audit.list(500): compact ≤ 120 KB, summary strips blobs, getDetail restores them", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      for (let t = 0; t < 30; t++) writeTraceTurn(env.daemon.traceService, 20);

      const full = await client.call("audit.list", { limit: 500, view: "full" });
      const summary = await client.call("audit.list", { limit: 500 });
      const compact = await client.call("audit.list", { limit: 500, view: "compact" });
      expect(full.items.length).toBe(500);
      expect(summary.items.length).toBe(500);
      expect(compact.compact!.rows.length).toBe(500);

      const fullBytes = bytes(full);
      const summaryBytes = bytes(summary);
      const compactBytes = bytes(compact);
      console.log(
        `[G7] audit.list(500) bytes: full=${(fullBytes / 1024).toFixed(1)}KB summary=${(summaryBytes / 1024).toFixed(1)}KB compact=${(compactBytes / 1024).toFixed(1)}KB`,
      );
      expect(compactBytes).toBeLessThanOrEqual(AUDIT_LIST_COMPACT_MAX_BYTES);
      expect(summaryBytes * 5).toBeLessThan(fullBytes);
      expect(summary.items.every((e) => e.item.args === undefined && e.item.result === undefined && e.item.detail === undefined)).toBe(true);
      expect(decodeAuditListCompact(compact.compact)).toEqual(summary.items);

      const row = summary.items.find((e) => e.item.kind === "tool")!;
      expect(row.item.hasDetail).toBe(true);
      const detail = await client.call("audit.getDetail", { id: row.item.id, turnId: row.item.turnId });
      expect(detail.entry?.item.result?.length ?? 0).toBeGreaterThan(1000);
      expect(detail.entry?.item.args?.length ?? 0).toBeGreaterThan(100);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 60_000);

  test("variable-arity turn lookups reuse ONE cached statement (hot statements never evicted)", async () => {
    const env = await createTestDaemon();
    try {
      const db = env.daemon.sqlite.db;
      const hotSql = "SELECT COUNT(*) AS n FROM agent_traces WHERE kind = ?";
      const hot = db.query(hotSql);
      for (let n = 1; n <= 700; n++) {
        env.daemon.repos.agentTraces.getTurns(Array.from({ length: n }, (_, i) => `turn-${n}-${i}`));
      }
      expect(db.query(hotSql)).toBe(hot);
    } finally {
      await env.cleanup();
    }
  }, 60_000);

  test(`${SOAK_ROUNDS} rounds hello + audit.list(500) + trace writes: ΔPriv ≤ +15 MiB (no EmptyWorkingSet)`, async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      for (let t = 0; t < 30; t++) writeTraceTurn(env.daemon.traceService, 20);

      const round = async () => {
        const hello = await client.call("system.hello", {
          clientName: "anna-desktop-nsh",
          clientVersion: "1.0.0",
          lastSeqId: 0,
        });
        expect(hello.syncMode).toBe("full_snapshot");
        const page = await client.call("audit.list", { limit: 500 });
        expect(page.items.length).toBe(500);
        writeTraceTurn(env.daemon.traceService, 5);
        // The harness keeps every pushed event; drop them so only daemon residency is measured.
        client.events.length = 0;
      };
      const settle = async () => {
        for (let i = 0; i < 3; i++) {
          Bun.gc(true);
          await Bun.sleep(20);
        }
      };

      // Warm-up absorbs the one-time allocator / statement-cache / JIT high-water ramp.
      for (let i = 0; i < WARMUP_ROUNDS; i++) await round();

      // Trend-based ΔPriv: sample every SAMPLE_EVERY rounds (after full GC) and compare the median of
      // the last 3 checkpoints against the first 3, so ±10 MiB allocator-arena jitter around a flat
      // plateau cannot fake a pass or a fail — only a real monotonic slope moves the medians.
      const samples: Array<ReturnType<typeof readProcessMemoryCounters>> = [];
      await settle();
      samples.push(readProcessMemoryCounters());
      const t0 = performance.now();
      for (let i = 1; i <= SOAK_ROUNDS; i++) {
        await round();
        if (i % SAMPLE_EVERY === 0) {
          await settle();
          samples.push(readProcessMemoryCounters());
        }
      }
      const elapsedMs = performance.now() - t0;

      const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
      const privs = samples.map((s) => s.privateBytes);
      const wss = samples.map((s) => s.workingSetBytes);
      const dPriv = median(privs.slice(-3)) - median(privs.slice(0, 3));
      const dWs = median(wss.slice(-3)) - median(wss.slice(0, 3));
      const rawDPriv = privs[privs.length - 1]! - privs[0]!;
      console.log(
        `[G7] soak ${SOAK_ROUNDS} rounds in ${elapsedMs.toFixed(0)}ms (${samples[0]!.source}): ` +
          `Priv checkpoints MiB [${privs.map((p) => (p / MiB).toFixed(1)).join(", ")}]; ` +
          `ΔPriv(trend) ${(dPriv / MiB).toFixed(2)} MiB, ΔPriv(raw) ${(rawDPriv / MiB).toFixed(2)} MiB, ` +
          `ΔWS(trend) ${(dWs / MiB).toFixed(2)} MiB`,
      );
      expect(dPriv).toBeLessThanOrEqual(SOAK_PRIV_DELTA_MAX_BYTES);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 180_000);
});
