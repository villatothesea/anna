/**
 * LIVE: real local `agy acp` (skipped when agy is not installed or ANNA_SKIP_LIVE_AGY=1).
 * Verifies per-session ANNA MCP injection (Bearer, zero global config writes), clean streamed text,
 * model/thinking config, warm-pool reuse (turn 2 = only `session/prompt` on the live process),
 * cold `session/load` after an explicit pool eviction, stale-session fallback, unknown-model fallback,
 * abort via `session/cancel`, and zero leftover agy processes (pool closed first).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AgyCliDriver } from "../src/harness/agy-driver.ts";
import type { AgentTurnEvent, AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { createTestDaemon } from "./helpers.ts";

const AGY = Bun.which("agy");
const LIVE = Boolean(AGY) && process.env.ANNA_SKIP_LIVE_AGY !== "1";

function aliveChildrenOf(pids: number[]): number[] {
  if (pids.length === 0 || process.platform !== "win32") return [];
  const filter = pids.map((p) => `ProcessId=${p} OR ParentProcessId=${p}`).join(" OR ");
  const out = Bun.spawnSync([
    "powershell.exe",
    "-NoProfile",
    "-Command",
    `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { $_.ProcessId }`,
  ]).stdout.toString();
  return out
    .split(/\s+/)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0);
}

describe.skipIf(!LIVE)("T19 LIVE: Antigravity via official `agy acp`", () => {
  test(
    "MCP tools over Bearer, clean text, model/thinking, session/load, stale + unknown fallback, abort, no leaks",
    async () => {
      const env = await createTestDaemon();
      const gw = env.daemon.mcpGateway;
      const mcpCalls: Array<{ method: string; bearer: boolean; queryToken: boolean; tool?: string }> = [];
      const origHandle = gw.handleHttpRequest.bind(gw);
      gw.handleHttpRequest = async (r: Request) => {
        if (r.method === "POST") {
          try {
            const body = JSON.parse(await r.clone().text()) as { method?: string; params?: { name?: string } };
            mcpCalls.push({
              method: body.method ?? "?",
              bearer: /^Bearer /i.test(r.headers.get("authorization") ?? ""),
              queryToken: new URL(r.url).searchParams.has("st"),
              ...(body.params?.name ? { tool: body.params.name } : {}),
            });
          } catch {
            // ignore
          }
        }
        return origHandle(r);
      };

      const globalMcpCfg = join(homedir(), ".gemini", "antigravity-cli", "mcp_config.json");
      const cfgBefore = existsSync(globalMcpCfg)
        ? { m: statSync(globalMcpCfg).mtimeMs, c: readFileSync(globalMcpCfg, "utf8") }
        : null;

      const spawnedPids: number[] = [];
      const registry = env.daemon.processRegistry;
      const origAttach = registry.attach.bind(registry);
      registry.attach = (key: string, pid: number) => {
        if (!spawnedPids.includes(pid)) spawnedPids.push(pid);
        origAttach(key, pid);
      };

      const driver = new AgyCliDriver();
      // Pooled turns (sessionScopeKey) hold one MCP lease per warm session, revoked on eviction.
      const pooled: Partial<AgentTurnRequest> = {
        sessionScopeKey: "t19:anna",
        mcpSessionLease: () => {
          const s = gw.issueSessionToken({ roleScope: "anna" });
          return { token: s.token, release: () => gw.revokeSessionToken(s.token) };
        },
      };
      const run = async (over: Partial<AgentTurnRequest> & { prompt: string }) => {
        const token = gw.issueSessionToken({ roleScope: "anna" }).token;
        const events: AgentTurnEvent[] = [];
        let deltas = "";
        const res = await driver.runTurn({
          cli: "antigravity",
          executablePath: AGY!,
          cwd: env.tempRoot,
          permissionMode: "bypass",
          mcpUrl: `${env.httpUrl}/mcp?st=${token}`,
          mcpSessionToken: token,
          env: { ...(process.env as Record<string, string>) },
          rawLogPath: join(env.tempRoot, "agy-acp.jsonl"),
          processGuardKey: `t19:${Date.now()}`,
          paths: env.daemon.paths,
          processRegistry: registry,
          onEvent: (e) => {
            events.push(e);
            if (e.type === "delta") deltas += e.text;
          },
          ...over,
        });
        gw.revokeSessionToken(token);
        const logs = events.flatMap((e) => (e.type === "log" ? [`${e.log.tag}:${e.log.msg}`] : []));
        return { res, deltas, logs };
      };

      try {
        // 1. New (pooled) session + model/thinking + ANNA MCP tool call
        const t1 = await run({
          ...pooled,
          modelId: "gemini-4-carbon",
          thinkingLevel: "low",
          prompt:
            "Call the anna MCP tool anna_list_projects_overview. Then reply with exactly one line: PROJECTS=<number of projects it returned>. Also remember the codeword ZEBRA-42 for later.",
        });
        console.log("[T19 turn1]", JSON.stringify({ text: t1.res.text, usage: t1.res.usage, logs: t1.logs }));
        expect(t1.res.exitCode).toBe(0);
        expect(t1.res.externalSid).toBeTruthy();
        expect(t1.logs.some((l) => l.includes("model=gemini-4-carbon thinking=low"))).toBe(true);
        const toolCalls = mcpCalls.filter((c) => c.method === "tools/call");
        expect(toolCalls.some((c) => c.tool === "anna_list_projects_overview")).toBe(true);
        expect(mcpCalls.every((c) => c.bearer && !c.queryToken)).toBe(true);
        expect(t1.res.text).toContain("PROJECTS=0");
        // Clean body: streamed deltas == final text, no CLI diagnostics / thought leakage
        expect(t1.deltas.trim()).toBe(t1.res.text);
        expect(t1.res.text).not.toMatch(/jetski|permission check|<thinking>/i);
        expect(t1.res.text.split("\n").length).toBeLessThanOrEqual(3);
        expect(driver.acpPool.size).toBe(1);
        const warmPid = driver.acpPool.pids()[0]!;

        // 2. Multi-turn on the WARM session: no respawn, no session/load — just session/prompt
        const t2 = await run({
          ...pooled,
          externalSid: t1.res.externalSid,
          modelId: "gemini-4-carbon",
          thinkingLevel: "low",
          prompt: "What codeword did I ask you to remember? Reply with only the codeword.",
        });
        console.log("[T19 turn2 warm]", JSON.stringify({ text: t2.res.text, usage: t2.res.usage, logs: t2.logs }));
        expect(t2.logs.some((l) => l.includes(`reuse warm session ${t1.res.externalSid}`))).toBe(true);
        expect(t2.logs.some((l) => l.includes("spawn ACP"))).toBe(false);
        expect(t2.logs.some((l) => l.includes("session/load"))).toBe(false);
        expect(driver.acpPool.pids()).toEqual([warmPid]);
        expect(t2.res.externalSid).toBe(t1.res.externalSid);
        expect(t2.res.text).toContain("ZEBRA-42");
        expect(t2.res.text).not.toContain("PROJECTS=");

        // 2b. Cold path: evict the pool explicitly → a fresh agy process restores memory via session/load
        await driver.acpPool.evictAll();
        expect(driver.acpPool.size).toBe(0);
        const t2b = await run({
          ...pooled,
          externalSid: t1.res.externalSid,
          modelId: "gemini-4-carbon",
          thinkingLevel: "low",
          prompt: "Repeat the codeword I asked you to remember. Reply with only the codeword.",
        });
        console.log("[T19 turn2b cold]", JSON.stringify({ text: t2b.res.text, usage: t2b.res.usage, logs: t2b.logs }));
        expect(t2b.logs.some((l) => l.includes(`session/load ${t1.res.externalSid}`))).toBe(true);
        expect(t2b.res.externalSid).toBe(t1.res.externalSid);
        expect(t2b.res.text).toContain("ZEBRA-42");
        // History replay must not leak into the new turn's body
        expect(t2b.res.text).not.toContain("PROJECTS=");
        expect(driver.acpPool.pids()).not.toContain(warmPid);

        // 3. Stale session id → transparent session/new; unknown model → default model, no crash
        const t3 = await run({
          externalSid: "00000000-0000-0000-0000-000000000000",
          modelId: "gemini-3-pro-legacy-unknown",
          thinkingLevel: "low",
          prompt: "Reply with exactly: OK3",
        });
        console.log("[T19 turn3]", JSON.stringify({ text: t3.res.text, logs: t3.logs }));
        expect(t3.res.exitCode).toBe(0);
        expect(t3.res.externalSid).toBeTruthy();
        expect(t3.res.externalSid).not.toBe("00000000-0000-0000-0000-000000000000");
        expect(t3.logs.some((l) => l.startsWith("warn:session/load failed"))).toBe(true);
        expect(t3.logs.some((l) => l.includes("not offered by this agent"))).toBe(true);
        expect(t3.res.text).toContain("OK3");

        // 4. Abort mid-turn → session/cancel, aborted=true, process reaped
        const ctrl = new AbortController();
        const t4p = run({
          signal: ctrl.signal,
          thinkingLevel: "low",
          prompt: "Count slowly from 1 to 400, one number per line.",
        });
        await Bun.sleep(9000);
        ctrl.abort();
        const t4 = await t4p;
        console.log("[T19 turn4]", JSON.stringify({ aborted: t4.res.aborted, logs: t4.logs.slice(-4) }));
        expect(t4.res.aborted).toBe(true);

        // 5. Zero leftovers: close the warm pool, then every spawned agy and its direct children are gone
        await driver.shutdown();
        expect(driver.acpPool.size).toBe(0);
        await Bun.sleep(500);
        expect(aliveChildrenOf(spawnedPids)).toEqual([]);

        // 6. Global agy MCP config untouched
        if (cfgBefore) {
          expect(statSync(globalMcpCfg).mtimeMs).toBe(cfgBefore.m);
          expect(readFileSync(globalMcpCfg, "utf8")).toBe(cfgBefore.c);
        }
      } finally {
        await driver.shutdown();
        await env.cleanup();
      }
    },
    420_000,
  );
});
