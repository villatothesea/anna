import { describe, expect, test } from "bun:test";
import type { AnnaServerEvent } from "@anna/shared";
import { createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

const PLUGIN = "anna.mathlab";

describe("T70: right-pane plugin agent channel (isolated plugin-scoped sessions)", () => {
  test("T70.1: list → create assistant → open → send streams an isolated reply that never touches ANNA's main conversation", async () => {
    const seen: Array<{ prompt: string; systemPrompt?: string; sessionScopeKey?: string; externalSid?: string | null; permissionMode?: string; cwd: string; mcpUrl?: string }> = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seen.push({
          prompt: req.prompt,
          systemPrompt: req.systemPrompt,
          sessionScopeKey: req.sessionScopeKey,
          externalSid: req.externalSid,
          permissionMode: req.permissionMode,
          cwd: req.cwd,
          mcpUrl: req.mcpUrl,
        });
        const sid = req.externalSid ?? `plugin-sid-${seen.length}`;
        req.onEvent({ type: "session_id", sessionId: sid });
        const reply = "好的，已添加函数。\n```mathlab-actions\n[{\"kind\":\"addFormula\",\"formula\":\"y=sin(x)\"}]\n```";
        req.onEvent({ type: "delta", text: reply.slice(0, 6) });
        req.onEvent({ type: "delta", text: reply.slice(6) });
        return { text: reply, externalSid: sid, costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const listed = await client.call("plugin.agent.list", { pluginId: PLUGIN });
      expect(listed.canCreate).toBe(true);
      expect(listed.agents[0]?.id).toBe("anna");
      expect(listed.agents[0]?.kind).toBe("orchestrator");

      const created = await client.call("plugin.agent.create", {
        pluginId: PLUGIN,
        name: "数学课件助教",
        role: "数学课件制作",
        instructions: "你擅长把数学概念做成课件。",
      });
      expect(created.created).toBe(true);
      expect(created.agent.kind).toBe("assistant");
      // Binding again with the same name returns the same profile
      const again = await client.call("plugin.agent.create", { pluginId: PLUGIN, name: "数学课件助教" });
      expect(again.created).toBe(false);
      expect(again.agent.id).toBe(created.agent.id);
      const relisted = await client.call("plugin.agent.list", { pluginId: PLUGIN });
      expect(relisted.agents.filter((a) => a.id === created.agent.id)).toHaveLength(1);

      const scopeKey = `plugin:${PLUGIN}:doc1:slide1`;
      const opened = await client.call("plugin.agent.session.open", { pluginId: PLUGIN, agentId: created.agent.id, scopeKey, title: "第 1 页" });
      expect(opened.messages).toHaveLength(0);
      expect(opened.session.scopeKey).toBe(scopeKey);
      // Re-opening the same scope returns the same session
      const reopened = await client.call("plugin.agent.session.open", { pluginId: PLUGIN, agentId: created.agent.id, scopeKey });
      expect(reopened.session.id).toBe(opened.session.id);

      const sent = await client.call("plugin.agent.session.send", {
        sessionId: opened.session.id,
        text: "画出正弦函数",
        context: "画布：空白 2D 坐标系",
        refs: [{ id: "A", kind: "point", label: "点 A", data: { x: 1, y: 2 } }, { bogus: true }],
      });
      expect(sent.message.role).toBe("user");
      expect(sent.message.text).toBe("画出正弦函数");
      expect(sent.message.refs).toHaveLength(1);

      const final = (await client.waitForEvent(
        (ev) => ev.type === "plugin.agent.message" && (ev.payload as { sessionId: string }).sessionId === opened.session.id,
      )) as AnnaServerEvent<"plugin.agent.message">;
      expect(final.transient).toBe(true);
      expect(final.payload.message.role).toBe("assistant");
      expect(final.payload.message.text).toContain("mathlab-actions");
      const deltas = client.events.filter((e) => e.type === "plugin.agent.delta") as AnnaServerEvent<"plugin.agent.delta">[];
      expect(deltas.map((d) => d.payload.textDelta).join("")).toBe(final.payload.message.text);
      expect(deltas.every((d) => d.payload.messageId === final.payload.message.id)).toBe(true);
      await client.waitForEvent((ev) => ev.type === "plugin.agent.turn" && (ev.payload as { state: string }).state === "done");

      // Turn shape: isolated scope key, read-only, persona system prompt, context + refs in prompt, no ANNA MCP
      expect(seen).toHaveLength(1);
      expect(seen[0]!.sessionScopeKey).toBe(`plugin:${opened.session.id}`);
      expect(seen[0]!.permissionMode).toBe("readOnly");
      expect(seen[0]!.mcpUrl).toBeUndefined();
      expect(seen[0]!.systemPrompt).toContain("数学课件助教");
      expect(seen[0]!.systemPrompt).toContain("隔离");
      expect(seen[0]!.prompt).toContain("<plugin_context>");
      expect(seen[0]!.prompt).toContain("点 A");
      expect(seen[0]!.prompt.endsWith("画出正弦函数")).toBe(true);
      expect(seen[0]!.cwd.replace(/\\/g, "/")).toContain("/sandbox/plugins/anna.mathlab");

      // History persisted in the plugin tables
      const hist = await client.call("plugin.agent.session.history", { sessionId: opened.session.id });
      expect(hist.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
      expect(hist.running).toBe(false);

      // Second turn resumes the session's own CLI sid
      await client.call("plugin.agent.session.send", { sessionId: opened.session.id, text: "再加一个余弦" });
      await waitUntil(async () => (await client.call("plugin.agent.session.history", { sessionId: opened.session.id })).messages.length === 4);
      expect(seen[1]!.externalSid).toBe("plugin-sid-1");

      // ISOLATION: nothing reached ANNA's main conversation, chat events or the global sid
      const annaHistory = await client.call("chat.history", { channel: "anna" });
      expect(annaHistory.messages).toHaveLength(0);
      expect(client.events.some((e) => e.type === "chat.message" || e.type === "chat.delta")).toBe(false);
      expect(env.daemon.repos.settings.getAnnaSidBinding().sid ?? null).toBeNull();

      // A different scope (another slide) is a different, empty session
      const other = await client.call("plugin.agent.session.open", { pluginId: PLUGIN, agentId: created.agent.id, scopeKey: `plugin:${PLUGIN}:doc1:slide2` });
      expect(other.session.id).not.toBe(opened.session.id);
      expect(other.messages).toHaveLength(0);

      // ANNA 总控 sessions are isolated as well
      const annaSession = await client.call("plugin.agent.session.open", { pluginId: PLUGIN, agentId: "anna", scopeKey });
      expect(annaSession.session.id).not.toBe(opened.session.id);
      await client.call("plugin.agent.session.send", { sessionId: annaSession.session.id, text: "你好" });
      await waitUntil(async () => (await client.call("plugin.agent.session.history", { sessionId: annaSession.session.id })).messages.length === 2);
      expect(seen[2]!.sessionScopeKey).toBe(`plugin:${annaSession.session.id}`);
      expect((await client.call("chat.history", { channel: "anna" })).messages).toHaveLength(0);
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T70.2: unknown agent / session are rejected; concurrent send in one session conflicts", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        await gate;
        return { text: "ok", externalSid: req.externalSid ?? "sid-x", costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      await expect(client.call("plugin.agent.session.open", { pluginId: PLUGIN, agentId: "sa_missing", scopeKey: "k" })).rejects.toThrow();
      await expect(client.call("plugin.agent.session.history", { sessionId: "pas_missing" })).rejects.toThrow();
      const { session } = await client.call("plugin.agent.session.open", { pluginId: PLUGIN, agentId: "anna", scopeKey: "k" });
      await client.call("plugin.agent.session.send", { sessionId: session.id, text: "first" });
      await expect(client.call("plugin.agent.session.send", { sessionId: session.id, text: "second" })).rejects.toThrow(/still running/);
      expect((await client.call("plugin.agent.session.history", { sessionId: session.id })).running).toBe(true);
      release();
      await waitUntil(async () => !(await client.call("plugin.agent.session.history", { sessionId: session.id })).running);
    } finally {
      release();
      await client.close();
      await env.cleanup();
    }
  });
});
