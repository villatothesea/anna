import { describe, expect, test } from "bun:test";
import { buildAnnaGlobalSystemPrompt } from "../src/harness/prompt-builder.ts";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

async function callMcpJsonRpc(
  httpUrl: string,
  token: string,
  method: string,
  params: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

async function callMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ status: number; isError: boolean; data: Record<string, unknown>; rpcError?: Record<string, unknown> }> {
  const { status, body } = await callMcpJsonRpc(httpUrl, token, "tools/call", {
    name,
    arguments: args,
  });
  const rpcError = body.error as Record<string, unknown> | undefined;
  const result = body.result as { isError?: boolean; content?: Array<{ text: string }> } | undefined;
  const text = result?.content?.[0]?.text ?? "{}";
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { status, isError: Boolean(result?.isError || rpcError), data, rpcError };
}

describe("T51: MCP anna_delete_global_memory", () => {
  test("deletes active global memory, increments version, emits memory.globalUpdated, refreshes prompt/snapshot, and errors on missing IDs", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      await client.call("system.hello", {
        clientName: "desktop",
        clientVersion: "1.0.0",
        lastSeqId: 0,
      });

      const annaMcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });

      // 1. Write a global memory item via MCP
      const written = await callMcpTool(env.httpUrl, annaMcp.token, "anna_write_global_memory", {
        category: "preference",
        content: "Temporary preference to be deleted via MCP",
      });
      expect(written.status).toBe(200);
      expect(written.isError).toBe(false);
      expect(written.data.ok).toBe(true);
      const writtenItem = written.data.item as { id: string; content: string };
      const versionAfterWrite = written.data.version as number;
      expect(writtenItem.id).toMatch(/^gmem_/);

      // Verify item is active and appears in system prompt with its ID
      const beforePrompt = buildAnnaGlobalSystemPrompt({
        globalMemory: env.daemon.repos.memory.listGlobalActive(),
      });
      expect(beforePrompt).toContain(writtenItem.id);
      expect(beforePrompt).toContain("Temporary preference to be deleted via MCP");
      expect(beforePrompt).toContain("anna_delete_global_memory");

      // 2. Delete the global memory item via MCP
      const eventPromise = client.waitForEvent(
        (ev) =>
          ev.type === "memory.globalUpdated" &&
          (ev.payload as { deletedId?: string }).deletedId === writtenItem.id,
      );
      const deleted = await callMcpTool(env.httpUrl, annaMcp.token, "anna_delete_global_memory", {
        memoryId: writtenItem.id,
      });
      expect(deleted.status).toBe(200);
      expect(deleted.isError).toBe(false);
      expect(deleted.data.ok).toBe(true);
      expect(deleted.data.memoryId).toBe(writtenItem.id);
      expect(deleted.data.version).toBe(versionAfterWrite + 1);

      // Verify journal event fired for live UI/snapshot sync
      const deletedEv = await eventPromise;
      expect((deletedEv.payload as { version: number; deletedId: string }).version).toBe(
        versionAfterWrite + 1,
      );

      // Verify item no longer appears in active global memory RPC, snapshot, or system prompt
      const activeViaRpc = await client.call("memory.getGlobal", {});
      expect(activeViaRpc.version).toBe(versionAfterWrite + 1);
      expect(activeViaRpc.items.some((m) => m.id === writtenItem.id)).toBe(false);

      const snapshot = await env.daemon.annaService.buildWorkspaceSnapshot();
      expect(snapshot.globalMemory.some((m) => m.id === writtenItem.id)).toBe(false);

      const afterPrompt = buildAnnaGlobalSystemPrompt({
        globalMemory: env.daemon.repos.memory.listGlobalActive(),
      });
      expect(afterPrompt).not.toContain(writtenItem.id);
      expect(afterPrompt).not.toContain("Temporary preference to be deleted via MCP");

      // 3. Deleting the same ID again returns clear NOT_FOUND error
      const deletedAgain = await callMcpTool(
        env.httpUrl,
        annaMcp.token,
        "anna_delete_global_memory",
        { memoryId: writtenItem.id },
      );
      expect(deletedAgain.status).toBe(200);
      expect(deletedAgain.isError).toBe(true);
      expect(deletedAgain.data.ok).toBe(false);
      expect(deletedAgain.data.errorCode).toBe("NOT_FOUND");
      expect(String(deletedAgain.data.message)).toContain(writtenItem.id);

      // 4. Deleting a non-existent ID returns clear NOT_FOUND error
      const missing = await callMcpTool(env.httpUrl, annaMcp.token, "anna_delete_global_memory", {
        memoryId: "gmem_nonexistent_id_12345",
      });
      expect(missing.status).toBe(200);
      expect(missing.isError).toBe(true);
      expect(missing.data.ok).toBe(false);
      expect(missing.data.errorCode).toBe("NOT_FOUND");
      expect(String(missing.data.message)).toContain("gmem_nonexistent_id_12345");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("only ANNA global scope exposes anna_delete_global_memory; sub_agent workers cannot access it", async () => {
    const env = await createTestDaemon();
    try {
      const annaMcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const workerMcp = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: "proj_fake",
        subAgentId: "sa_fake",
      });

      const annaToolsRes = await callMcpJsonRpc(env.httpUrl, annaMcp.token, "tools/list", {});
      const annaTools = ((annaToolsRes.body.result as { tools?: Array<{ name: string }> })?.tools ?? []).map(
        (t) => t.name,
      );
      expect(annaTools).toContain("anna_write_global_memory");
      expect(annaTools).toContain("anna_delete_global_memory");

      const workerToolsRes = await callMcpJsonRpc(env.httpUrl, workerMcp.token, "tools/list", {});
      const workerTools = ((workerToolsRes.body.result as { tools?: Array<{ name: string }> })?.tools ?? []).map(
        (t) => t.name,
      );
      expect(workerTools).not.toContain("anna_delete_global_memory");
      expect(workerTools).not.toContain("anna_write_global_memory");

      const workerCall = await callMcpTool(
        env.httpUrl,
        workerMcp.token,
        "anna_delete_global_memory",
        { memoryId: "gmem_any" },
      );
      expect(workerCall.isError).toBe(true);
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
