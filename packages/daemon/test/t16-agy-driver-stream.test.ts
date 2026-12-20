import { describe, expect, test } from "bun:test";
import { AgyCliDriver } from "../src/harness/agy-driver.ts";
import type { AgentTurnEvent, AgentTurnRequest } from "../src/harness/driver.interface.ts";

const CID = "5fd34181-2b29-4f48-aa36-63a85104d5b2";

describe("T16: Antigravity (agy) stream-json parsing & multi-turn self-heal", () => {
  const driver = new AgyCliDriver();

  test("parses real agy stream-json init / step_update / result envelopes", () => {
    const init = driver.parseAgyChunk(JSON.stringify({ event: "init", conversation_id: CID, init: { cwd: "C:/x"} }));
    expect(init).toEqual({ text: "", sessionId: CID });

    const userStep = driver.parseAgyChunk(
      JSON.stringify({ event: "step_update", step_update: { conversation_id: CID, step_index: 0, state: "DONE", step_type: "user_input" } }),
    );
    expect(userStep.text).toBe("");

    const delta = driver.parseAgyChunk(
      JSON.stringify({
        event: "step_update",
        step_update: { conversation_id: CID, step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "PONG" },
      }),
    );
    expect(delta.text).toBe("PONG");
    expect(delta.sessionId).toBe(CID);

    const result = driver.parseAgyChunk(
      JSON.stringify({ event: "result", result: { conversation_id: CID, status: "SUCCESS", response: "PONG\n", num_turns: 1 } }),
    );
    expect(result.finalResponse).toBe("PONG\n");
    expect(result.error).toBeUndefined();
    expect(result.text).toBe("");
  });

  test("tool steps become logs, tool errors / denied actions / ERROR results are surfaced", () => {
    const toolActive = driver.parseAgyChunk(
      JSON.stringify({ event: "step_update", step_update: { step_type: "tool", state: "ACTIVE", tool_name: "mcp__anna__post", tool_info: { name: "mcp__anna__post" } } }),
    );
    expect(toolActive.text).toBe("");
    expect(toolActive.logs).toEqual([{ tag: "mcp", msg: "call mcp__anna__post" }]);

    const toolErr = driver.parseAgyChunk(
      JSON.stringify({
        event: "step_update",
        step_update: { step_type: "tool", state: "ERROR", tool_name: "write_file", tool_info: { error: { type: "TOOL_ERROR", message: "permission check failed\nmore" } } },
      }),
    );
    expect(toolErr.logs?.[0]).toEqual({ tag: "err", msg: "write_file: permission check failed" });

    const denied = driver.parseAgyChunk(
      JSON.stringify({ event: "result", result: { conversation_id: CID, status: "SUCCESS", response: "", denied_actions: [{ action: "write_file", display_name: "Edit" }] } }),
    );
    expect(denied.logs?.[0]?.msg).toContain("write_file");
    expect(denied.error).toBeUndefined();

    const failed = driver.parseAgyChunk(
      JSON.stringify({ event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: "invalid model selection" } }),
    );
    expect(failed.error).toBe("invalid model selection");
    expect(failed.sessionId).toBeUndefined();
  });

  test("plain-text CLI diagnostics never leak into assistant text", () => {
    const diag = driver.parseAgyChunk("jetski: no output produced — a tool required the \"write_file\" permission");
    expect(diag.text).toBe("");
    expect(diag.diagnostic).toContain("jetski");
    expect(driver.parseAgyChunk("[1,2]").text).toBe("");
    expect(driver.parseAgyChunk(JSON.stringify({ event: "heartbeat", text: "noise" })).text).toBe("");
  });

  test("legacy generic delta shapes still parse", () => {
    const out = driver.parseAgyChunk(JSON.stringify({ session_id: "agy_7", delta: "Agy OK" }));
    expect(out).toEqual({ text: "Agy OK", sessionId: "agy_7" });
    expect(driver.parseAgyChunk(JSON.stringify({ type: "thinking", text: "hmm" })).text).toBe("");
  });

  test("stale --conversation id self-heals by retrying once as a new conversation", async () => {
    const d = new AgyCliDriver();
    const calls: Array<string | null> = [];
    (d as unknown as { spawnOnce: (r: unknown, m: unknown, id: string | null) => Promise<unknown> }).spawnOnce = async (
      _req: unknown,
      _mode: unknown,
      conversationId: string | null,
    ) => {
      calls.push(conversationId);
      if (conversationId) {
        return { text: "", error: `conversation "${conversationId}" not found`, diagnostics: [], stderr: "", sessionId: conversationId, exitCode: 1, aborted: false };
      }
      return { text: "fresh reply", error: "", diagnostics: [], stderr: "", sessionId: "new-cid", exitCode: 0, aborted: false };
    };
    const events: AgentTurnEvent[] = [];
    const req = {
      cli: "antigravity",
      executablePath: "agy.exe",
      cwd: ".",
      prompt: "hi",
      externalSid: "stale-cid",
      env: { ANNA_AGY_USE_PRINT: "1" },
      rawLogPath: "",
      processGuardKey: "k",
      onEvent: (e: AgentTurnEvent) => events.push(e),
    } as unknown as AgentTurnRequest;
    const res = await d.runTurn(req);
    expect(calls).toEqual(["stale-cid", null]);
    expect(res.text).toBe("fresh reply");
    expect(res.externalSid).toBe("new-cid");
    expect(events.some((e) => e.type === "log" && e.log.tag === "warn")).toBe(true);
  });

  test("non-stale errors are not retried and surface the error text", async () => {
    const d = new AgyCliDriver();
    let n = 0;
    (d as unknown as { spawnOnce: () => Promise<unknown> }).spawnOnce = async () => {
      n += 1;
      return { text: "", error: "invalid model selection", diagnostics: [], stderr: "error: invalid", sessionId: "cid", exitCode: 1, aborted: false };
    };
    const res = await d.runTurn({
      cli: "antigravity",
      executablePath: "agy.exe",
      cwd: ".",
      prompt: "hi",
      externalSid: "cid",
      env: { ANNA_AGY_USE_PRINT: "1" },
      rawLogPath: "",
      processGuardKey: "k",
      onEvent: () => {},
    } as unknown as AgentTurnRequest);
    expect(n).toBe(1);
    expect(res.text).toBe("invalid model selection");
    expect(res.exitCode).toBe(1);
  });
});
