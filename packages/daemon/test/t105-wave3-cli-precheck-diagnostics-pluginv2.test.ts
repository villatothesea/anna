import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extractZhPinyinInitials,
  searchCommandPalette,
  validatePluginEventSubscriptions,
  type CommandPaletteItem,
} from "@anna/shared";
import { probeCustomEndpoint } from "../src/cli-supply/endpoint-probe.ts";
import { scanExternalCliSessions } from "../src/cli-supply/session-importer.ts";
import { DiagnosticsService, EventLoopLagRing, redactSensitiveText } from "../src/diagnostics/diagnostics.service.ts";
import { TerminalAgentHooksRegistry } from "../src/harness/terminal-agent-hooks.ts";
import { runDeliverablePrecheck } from "../src/orchestrator/deliverable-precheck.ts";
import { PluginV2Runtime } from "../src/plugins/plugin-v2-runtime.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Wave 3 O-P1-2, O-P1-3 & N-P1-3: CLI Import/Probe, Hooks, Precheck, Ctrl+K, Diagnostics & Plugin 2.0", () => {
  test("External CLI session scanner discovers Antigravity/Codex/OpenCode sessions and marks alreadyImported", () => {
    const home = makeTempDir("anna-t101-home-");
    mkdirSync(join(home, ".gemini", "antigravity-cli", "brain", "conv-agy-1001"), { recursive: true });
    mkdirSync(join(home, ".codex", "sessions", "2026-12-18"), { recursive: true });
    writeFileSync(join(home, ".codex", "sessions", "2026-12-18", "codex-sid-42.jsonl"), "{}\n");
    mkdirSync(join(home, ".local", "share", "opencode", "storage", "session"), { recursive: true });
    writeFileSync(join(home, ".local", "share", "opencode", "storage", "session", "oc-sid-7.json"), "{}");

    const found = scanExternalCliSessions({
      homeDir: home,
      existingExternalSids: new Set(["codex-sid-42"]),
    });
    expect(found.length).toBe(3);
    expect(found.find((s) => s.externalSid === "codex-sid-42")?.alreadyImported).toBe(true);
    expect(found.find((s) => s.externalSid === "conv-agy-1001")?.cliDriver).toBe("antigravity");
    expect(found.find((s) => s.externalSid === "oc-sid-7")?.cliDriver).toBe("opencode");
  });

  test("Custom endpoint live probe classifies agent/chat/failed and detects silent model substitution", async () => {
    // 1. Real tool calling -> capability="agent"
    const agentRes = await probeCustomEndpoint(
      { baseUrl: "https://api.example.test/v1", apiKey: "sk-test", model: "my-model-v1" },
      async () =>
        new Response(
          JSON.stringify({
            model: "my-model-v1-202612",
            choices: [
              {
                message: {
                  role: "assistant",
                  tool_calls: [{ id: "tc_1", type: "function", function: { name: "anna_probe_ping", arguments: "{\"ok\":true}" } }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
    );
    expect(agentRes.capability).toBe("agent");
    expect(agentRes.supportsToolCalling).toBe(true);
    expect(agentRes.modelMismatch).toBe(false);

    // 2. Chat only + silent upstream model swap -> capability="chat" & modelMismatch=true
    const swappedRes = await probeCustomEndpoint(
      { baseUrl: "https://api.example.test/v1", model: "claude-opus-5" },
      async () =>
        new Response(
          JSON.stringify({
            model: "gpt-3.5-turbo",
            choices: [{ message: { role: "assistant", content: "Hello!" } }],
          }),
          { status: 200 },
        ),
    );
    expect(swappedRes.capability).toBe("chat");
    expect(swappedRes.supportsToolCalling).toBe(false);
    expect(swappedRes.modelMismatch).toBe(true);
    expect(swappedRes.errorMessage).toContain("gpt-3.5-turbo");

    // 3. HTTP 401 -> capability="failed"
    const failRes = await probeCustomEndpoint(
      { baseUrl: "https://api.example.test/v1", model: "bad-model" },
      async () => new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401 }),
    );
    expect(failRes.capability).toBe("failed");
    expect(failRes.httpStatus).toBe(401);
  });

  test("Terminal ANNA_TERMINAL_ID hook registry isolates states cleanly", () => {
    const hooks = new TerminalAgentHooksRegistry();
    const env = TerminalAgentHooksRegistry.buildTerminalEnv("term_1", 48219);
    expect(env.ANNA_TERMINAL_ID).toBe("term_1");

    hooks.reportState({ terminalId: "term_1", state: "running", label: "codex", subAgentId: "sa_1" });
    hooks.reportState({ terminalId: "term_1", state: "needs_input" });
    const list = hooks.listStates();
    expect(list.length).toBe(1);
    expect(list[0]!.state).toBe("needs_input");
    expect(list[0]!.label).toBe("codex");
  });

  test("Zero-cost deliverable precheck catches missing files, bad PNG headers, dead MD links & placeholders", () => {
    const dir = makeTempDir("anna-t101-precheck-");

    // Missing file
    const missing = runDeliverablePrecheck({ path: join(dir, "nope.md"), purpose: "deliverable" });
    expect(missing.passed).toBe(false);
    expect(missing.issues.some((i) => i.code === "file_missing")).toBe(true);

    // Corrupt PNG
    const badPng = join(dir, "bad.png");
    writeFileSync(badPng, "NOT_A_PNG_HEADER");
    const badPngRes = runDeliverablePrecheck({ path: badPng, purpose: "verification" });
    expect(badPngRes.passed).toBe(false);
    expect(badPngRes.issues.some((i) => i.code === "invalid_image_header")).toBe(true);

    // Valid PNG
    const goodPng = join(dir, "good.png");
    writeFileSync(goodPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
    expect(runDeliverablePrecheck({ path: goodPng, purpose: "verification" }).passed).toBe(true);

    // Markdown with dead relative link + TODO marker
    const docPath = join(dir, "report.md");
    writeFileSync(docPath, "# Report\nSee [missing](./missing-target.md)\nTODO fill metrics\n");
    const mdRes = runDeliverablePrecheck({ path: docPath, purpose: "deliverable" });
    expect(mdRes.passed).toBe(false);
    expect(mdRes.issues.some((i) => i.code === "broken_markdown_link")).toBe(true);
    expect(mdRes.issues.some((i) => i.code === "placeholder_marker")).toBe(true);
  });

  test("Global Ctrl+K command palette ranks zh-CN pinyin initials, C-xxx card codes & actions", () => {
    expect(extractZhPinyinInitials("架构审计")).toBe("jgsj");

    const items: CommandPaletteItem[] = [
      { id: "p1", kind: "project", title: "架构审计平台", subtitle: "E:/repo/arch" },
      { id: "c1", kind: "card", title: "C-090 · Wave 2+3 全部能力", cardCode: "C-090" },
      { id: "a1", kind: "action", title: "导出脱敏诊断包", actionId: "export_diagnostics" },
    ];

    const pinyinHits = searchCommandPalette(items, "jgsj");
    expect(pinyinHits[0]?.item.id).toBe("p1");

    const cardHits = searchCommandPalette(items, "c-090");
    expect(cardHits[0]?.item.id).toBe("c1");

    const actionHits = searchCommandPalette(items, "zdb");
    expect(actionHits.some((m) => m.item.id === "a1")).toBe(true);
  });

  test("Redacted diagnostics bundle strips secrets & EventLoopLagRing stays bounded (>150ms only)", () => {
    const dir = makeTempDir("anna-t101-diag-");
    const ring = new EventLoopLagRing({ thresholdMs: 150, capacity: 8 });
    ring.record(40); // ignored (< 150ms)
    for (let i = 0; i < 12; i++) {
      ring.record(160 + i * 10);
    }
    const snap = ring.snapshot();
    expect(snap.samples.length).toBe(8);
    expect(snap.maxLagMs).toBe(270);

    const { text, redactedCount } = redactSensitiveText(
      '{"apiKey":"sk-secret1234567890","header":"Bearer abc.def.ghi","token":"ghp_1234567890abcdef"}',
    );
    expect(text).not.toContain("sk-secret1234567890");
    expect(text).not.toContain("abc.def.ghi");
    expect(redactedCount).toBeGreaterThanOrEqual(2);

    const diag = new DiagnosticsService({
      dataDir: dir,
      lagRing: ring,
      collectSnapshot: () => ({
        authToken: "super-secret-token-value",
        note: "Bearer my-live-jwt-token-xyz",
      }),
    });
    const res = diag.exportRedactedBundle();
    expect(res.eventLoopLagCount).toBe(8);
    expect(res.redactedFieldsCount).toBeGreaterThanOrEqual(2);
    const written = readFileSync(res.bundlePath, "utf8");
    expect(written).not.toContain("super-secret-token-value");
    expect(written).not.toContain("my-live-jwt-token-xyz");
  });

  test("Plugin Protocol 2.0: consentFingerprint re-consent, closed-set event bus & @plugin toolization", async () => {
    // Closed-set validation rejects wildcards & arbitrary internal events
    const subCheck = validatePluginEventSubscriptions([
      "worker.statusChanged",
      "merge.completed",
      "*",
      "internal.secretFirehose",
    ]);
    expect(subCheck.valid).toBe(false);
    expect(subCheck.accepted).toEqual(["worker.statusChanged", "merge.completed"]);
    expect(subCheck.rejected).toEqual(["*", "internal.secretFirehose"]);

    const rt = new PluginV2Runtime();
    const regV1 = rt.registerPlugin({
      canonicalId: "anna.mathlab",
      version: "2.0.0",
      permissions: ["formula:verify"],
      subscribedEvents: ["worker.statusChanged", "*"],
      tools: [{ name: "verify_formula", description: "Verify LaTeX formula", readOnly: true }],
      executor: (_id, toolName, args) => ({ verified: true, toolName, expr: args.expr }),
    });
    expect(regV1.approved).toBe(false);
    expect(regV1.requiresReconsent).toBe(true);
    expect(regV1.rejectedEvents).toEqual(["*"]);

    // Unconsented plugin CANNOT receive events or invoke tools
    expect(rt.publishClosedEvent("worker.statusChanged", { id: "sa_1" }).deliveredPluginIds).toEqual([]);
    await expect(
      rt.invokeTool({ canonicalId: "anna.mathlab", toolName: "verify_formula", args: { expr: "E=mc^2" } }),
    ).rejects.toThrow(/re-signing|PLUGIN_RECONSENT_REQUIRED/);

    // User approves consentFingerprint -> events & @plugin tools activate!
    rt.approveConsent("anna.mathlab", regV1.currentFingerprint);
    expect(rt.listActiveTools().map((t) => t.handle)).toEqual(["@anna.mathlab.verify_formula"]);
    const inv = await rt.invokeTool({
      canonicalId: "anna.mathlab",
      toolName: "verify_formula",
      args: { expr: "a^2 + b^2 = c^2" },
    });
    expect(inv.ok).toBe(true);
    expect((inv.result as { verified: boolean }).verified).toBe(true);

    // Closed-set event delivery: subscribed topic delivered, unsubscribed topic NOT delivered
    expect(rt.publishClosedEvent("worker.statusChanged", { status: "review" }).deliveredPluginIds).toEqual([
      "anna.mathlab",
    ]);
    expect(rt.publishClosedEvent("decision.opened", { id: "dec_1" }).deliveredPluginIds).toEqual([]);
    expect(rt.listDeliveredEvents("anna.mathlab").length).toBe(1);

    // Plugin upgrade adds a new permission -> consentFingerprint changes -> automatic revocation!
    const regV2 = rt.registerPlugin({
      canonicalId: "anna.mathlab",
      version: "2.1.0",
      permissions: ["formula:verify", "fs:write"],
      subscribedEvents: ["worker.statusChanged"],
      tools: [{ name: "verify_formula", description: "Verify LaTeX formula", readOnly: true }],
    });
    expect(regV2.currentFingerprint).not.toBe(regV1.currentFingerprint);
    expect(regV2.approved).toBe(false);
    expect(regV2.requiresReconsent).toBe(true);
    expect(rt.listActiveTools().length).toBe(0);
    await expect(
      rt.invokeTool({ canonicalId: "anna.mathlab", toolName: "verify_formula" }),
    ).rejects.toThrow(/re-signing|PLUGIN_RECONSENT_REQUIRED/);
  });
});
