import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { getLogoMimeType } from "../src/config/logo-detector.ts";
import { AnnaDaemon } from "../src/daemon.ts";
import { AcpStdioDriver, classifyAcpDisconnectError } from "../src/harness/acp-driver.ts";
import type { AgentTurnEvent, AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { buildAnnaGlobalSystemPrompt, buildCaptainSystemPrompt } from "../src/harness/prompt-builder.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import {
  detectNetworkDisconnectFromError,
  detectNetworkDisconnectFromTurnResult,
} from "../src/orchestrator/network-recovery.ts";
import {
  decodeBmpToPng,
  isBmpBuffer,
  isPngBuffer,
  parseBase64DataUrl,
} from "../src/utils/image-transcode.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

/** Builds a valid uncompressed Windows BMP (24-bpp or 32-bpp, bottom-up or top-down). */
function buildTestBmp(opts: {
  width: number;
  height: number;
  bpp: 24 | 32;
  topDown?: boolean;
  zeroAlpha?: boolean;
  bitfields?: boolean;
}): Buffer {
  const { width, height, bpp, topDown = false, zeroAlpha = false, bitfields = false } = opts;
  const dibSize = bitfields && bpp === 32 ? 56 : 40;
  const pixelOffset = 14 + dibSize;
  const rowStride = Math.floor((bpp * width + 31) / 32) * 4;
  const pixelSize = rowStride * height;
  const fileSize = pixelOffset + pixelSize;
  const buf = Buffer.alloc(fileSize, 0);

  // BITMAPFILEHEADER
  buf[0] = 0x42; // 'B'
  buf[1] = 0x4d; // 'M'
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(pixelOffset, 10);

  // BITMAPINFOHEADER
  buf.writeUInt32LE(dibSize, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(topDown ? -height : height, 22);
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(bpp, 28);
  buf.writeUInt32LE(bitfields && bpp === 32 ? 3 : 0, 30); // BI_BITFIELDS or BI_RGB
  buf.writeUInt32LE(pixelSize, 34);

  if (bitfields && bpp === 32) {
    buf.writeUInt32LE(0x00ff0000, 54); // R
    buf.writeUInt32LE(0x0000ff00, 58); // G
    buf.writeUInt32LE(0x000000ff, 62); // B
    buf.writeUInt32LE(0xff000000, 66); // A
  }

  for (let y = 0; y < height; y++) {
    const rowOff = pixelOffset + y * rowStride;
    for (let x = 0; x < width; x++) {
      if (bpp === 24) {
        buf[rowOff + x * 3] = 0x10; // B
        buf[rowOff + x * 3 + 1] = 0x80; // G
        buf[rowOff + x * 3 + 2] = 0xf0; // R
      } else {
        buf[rowOff + x * 4] = 0x20; // B
        buf[rowOff + x * 4 + 1] = 0x90; // G
        buf[rowOff + x * 4 + 2] = 0xe0; // R
        buf[rowOff + x * 4 + 3] = zeroAlpha ? 0x00 : 0xff; // A
      }
    }
  }
  return buf;
}

const FAKE_FLAKY_ACP_AGENT = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const LOG = process.env.FAKE_ACP_LOG;
const STATE_FILE = process.env.FAKE_ACP_STATE;
const pid = process.pid;
let buf = "";
let counter = 0;
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const log = (o) => appendFileSync(LOG, JSON.stringify({ pid, t: Date.now(), ...o }) + "\\n");
const nextCrashCounter = (key) => {
  const st = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
  const n = (st[key] || 0) + 1;
  st[key] = n;
  writeFileSync(STATE_FILE, JSON.stringify(st), "utf8");
  return n;
};
function handle(msg) {
  if (msg.id === undefined || !msg.method) return;
  log({ method: msg.method, params: msg.params });
  switch (msg.method) {
    case "initialize":
      return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } } });
    case "session/new": {
      const sessionId = "heal-sid-" + pid + "-" + (++counter);
      return send({ id: msg.id, result: { sessionId, configOptions: [] } });
    }
    case "session/load": {
      if (!String(msg.params.sessionId).startsWith("heal-sid-")) {
        return send({ id: msg.id, error: { code: -32002, message: "Session not found" } });
      }
      return send({ id: msg.id, result: { configOptions: [] } });
    }
    case "session/prompt": {
      const sid = msg.params.sessionId;
      const text = msg.params.prompt.map((p) => p.text).join("");
      if (text.includes("CRASH_ONCE_BEFORE_STREAM")) {
        const hit = nextCrashCounter("before");
        if (hit === 1) {
          process.exit(1);
        }
        send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "healed-before-stream ok" } } } });
        return send({ id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0 } } });
      }
      if (text.includes("CRASH_ONCE_MID_STREAM") && !text.includes("ACP Auto-Reconnect")) {
        const hit = nextCrashCounter("mid");
        if (hit === 1) {
          send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "PART-1-STREAMED" } } } });
          setTimeout(() => process.exit(1), 25);
          return;
        }
      }
      if (text.includes("ACP Auto-Reconnect")) {
        send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "PART-2-CONTINUED" } } } });
        return send({ id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 10, cachedReadTokens: 0, cachedWriteTokens: 0 } } });
      }
      if (text.includes("STALE_SESSION_ONCE")) {
        const hit = nextCrashCounter("stale");
        if (hit === 1) {
          return send({ id: msg.id, error: { code: -32002, message: "Session not found" } });
        }
        const hasHandoff = text.includes("ZEBRA-HANDOFF");
        send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "recreated-session handoff=" + hasHandoff } } } });
        return send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
      if (text.includes("INVALID_PARAMS_ERR")) {
        return send({ id: msg.id, error: { code: -32602, message: "Invalid params" } });
      }
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok:" + sid } } } });
      return send({ id: msg.id, result: { stopReason: "end_turn" } });
    }
    default:
      return send({ id: msg.id, error: { code: -32601, message: "not supported" } });
  }
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
`;

function setupFlakyFake() {
  const dir = createTempDir("anna-t41-acp-");
  const agentPath = join(dir, "fake-flaky-acp.ts");
  const logPath = join(dir, "acp.jsonl");
  const statePath = join(dir, "state.json");
  writeFileSync(agentPath, FAKE_FLAKY_ACP_AGENT, "utf8");
  const readLog = () =>
    existsSync(logPath)
      ? readFileSync(logPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { pid: number; method: string; params?: Record<string, unknown> })
      : [];
  return { dir, agentPath, logPath, statePath, readLog };
}

function makeAcpReq(
  fake: ReturnType<typeof setupFlakyFake>,
  registry: ProcessTreeRegistry,
  over: Partial<AgentTurnRequest> & { prompt: string },
): { req: AgentTurnRequest; events: AgentTurnEvent[]; logs: () => string[] } {
  const events: AgentTurnEvent[] = [];
  const req: AgentTurnRequest = {
    cli: "antigravity",
    executablePath: process.execPath,
    cwd: fake.dir,
    systemPrompt: "SYS",
    env: {
      ...(process.env as Record<string, string>),
      FAKE_ACP_LOG: fake.logPath,
      FAKE_ACP_STATE: fake.statePath,
    },
    rawLogPath: join(fake.dir, "raw.jsonl"),
    processGuardKey: "t41:scope",
    sessionScopeKey: "t41:scope",
    paths: resolveAnnaPaths(join(fake.dir, ".anna")),
    processRegistry: registry,
    onEvent: (e) => events.push(e),
    ...over,
  };
  return {
    req,
    events,
    logs: () => events.flatMap((e) => (e.type === "log" ? [`${e.log.tag}:${e.log.msg}`] : [])),
  };
}

describe("T41: ACP self-healing, BMP/attachment resilience, no project budget cap, De-Bot & wave archive", () => {
  test("T41.1: Warm ACP disconnect before stream auto-heals via fresh process + session/load without failing turn", async () => {
    const fake = setupFlakyFake();
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver({ maxReconnectAttempts: 2, reconnectBackoffMs: [10, 20] });
    try {
      const r1 = await driver.runAcpTurn(makeAcpReq(fake, registry, { prompt: "warmup" }).req, [fake.agentPath]);
      expect(r1.exitCode).toBe(0);
      expect(r1.externalSid).toBeTruthy();

      const t2 = makeAcpReq(fake, registry, {
        prompt: "CRASH_ONCE_BEFORE_STREAM",
        externalSid: r1.externalSid,
      });
      const r2 = await driver.runAcpTurn(t2.req, [fake.agentPath]);
      expect(r2.exitCode).toBe(0);
      expect(r2.aborted).toBe(false);
      expect(r2.text).toBe("healed-before-stream ok");
      expect(r2.externalSid).toBe(r1.externalSid);
      expect(t2.logs().some((l) => l.includes("auto-healing attempt 1/2"))).toBe(true);
      expect(t2.logs().some((l) => l.includes("ACP connection self-healed on retry #1"))).toBe(true);

      const log = fake.readLog();
      const pids = [...new Set(log.map((l) => l.pid))];
      expect(pids.length).toBe(2);
      expect(log.some((l) => l.method === "session/load")).toBe(true);
    } finally {
      await driver.shutdown();
    }
  }, 30_000);

  test("T41.2 (A-5): Mid-stream ACP disconnect after partial output fails honestly without continuation prompt stitching", async () => {
    const fake = setupFlakyFake();
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver({ maxReconnectAttempts: 2, reconnectBackoffMs: [10, 20] });
    try {
      const t1 = makeAcpReq(fake, registry, { prompt: "CRASH_ONCE_MID_STREAM" });
      const r1 = await driver.runAcpTurn(t1.req, [fake.agentPath]);
      expect(r1.exitCode).toBe(1);
      expect(r1.text).toContain("PART-1-STREAMED");
      expect(r1.text).not.toContain("PART-2-CONTINUED");
      expect(t1.logs().some((l) => l.includes("auto-healing attempt"))).toBe(false);
    } finally {
      await driver.shutdown();
    }
  }, 30_000);

  test("T41.3: Stale session (-32002) on warm prompt heals with handoff; non-recoverable (-32602) never retries", async () => {
    const fake = setupFlakyFake();
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver({ maxReconnectAttempts: 2, reconnectBackoffMs: [10, 20] });
    try {
      const r0 = await driver.runAcpTurn(makeAcpReq(fake, registry, { prompt: "init" }).req, [fake.agentPath]);
      expect(r0.exitCode).toBe(0);

      const tStale = makeAcpReq(fake, registry, {
        prompt: "STALE_SESSION_ONCE",
        externalSid: r0.externalSid,
        newSessionPreamble: "<recent_conversation_handoff>\nZEBRA-HANDOFF\n</recent_conversation_handoff>",
      });
      const rStale = await driver.runAcpTurn(tStale.req, [fake.agentPath]);
      expect(rStale.exitCode).toBe(0);
      expect(rStale.text).toBe("recreated-session handoff=true");
      expect(rStale.externalSid).not.toBe(r0.externalSid);

      // Non-recoverable JSON-RPC -32602 must fail fast with 0 reconnect attempts
      const tInvalid = makeAcpReq(fake, registry, {
        prompt: "INVALID_PARAMS_ERR",
        externalSid: rStale.externalSid,
      });
      const rInvalid = await driver.runAcpTurn(tInvalid.req, [fake.agentPath]);
      expect(rInvalid.exitCode).toBe(1);
      expect(tInvalid.logs().some((l) => l.includes("auto-healing"))).toBe(false);

      expect(classifyAcpDisconnectError(new Error("ACP connection closed"), false).recoverable).toBe(true);
      expect(classifyAcpDisconnectError({ code: -32602, message: "Invalid params" }, true).recoverable).toBe(false);
    } finally {
      await driver.shutdown();
    }
  }, 30_000);

  test("T41.4: NetworkRecovery detects ACP/transport disconnects while ignoring normal replies", () => {
    expect(detectNetworkDisconnectFromError(new Error("ACP connection closed"))).toBeTruthy();
    expect(detectNetworkDisconnectFromError(new Error("write EPIPE"))).toBeTruthy();
    expect(
      detectNetworkDisconnectFromTurnResult({
        text: "ACP connection closed",
        exitCode: 1,
        aborted: false,
      }),
    ).toBeTruthy();
    expect(
      detectNetworkDisconnectFromTurnResult({
        text: "### Summary\nFixed ACP connection closed handling.\n```ts\nconst x = 1;\n```",
        exitCode: 0,
        aborted: false,
      }),
    ).toBeNull();
  });

  test("T41.5: Pure-TS BMP → PNG transcoder handles 24-bpp, 32-bpp XRGB (zero alpha), BI_BITFIELDS & robust data URLs", () => {
    const bmp24 = buildTestBmp({ width: 4, height: 3, bpp: 24 });
    const bmp32ZeroAlpha = buildTestBmp({ width: 4, height: 3, bpp: 32, zeroAlpha: true });
    const bmp32Bitfields = buildTestBmp({ width: 4, height: 3, bpp: 32, topDown: true, bitfields: true });

    expect(isBmpBuffer(bmp24)).toBe(true);
    const png24 = decodeBmpToPng(bmp24);
    const png32 = decodeBmpToPng(bmp32ZeroAlpha);
    const pngBf = decodeBmpToPng(bmp32Bitfields);

    expect(png24 && isPngBuffer(png24)).toBe(true);
    expect(png32 && isPngBuffer(png32)).toBe(true);
    expect(pngBf && isPngBuffer(pngBf)).toBe(true);
    expect(getLogoMimeType("shot.bmp")).toBe("image/bmp");

    // Robust dataUrl parser handles extra charset params & line-wrapped base64
    const wrapped = `data:image/bmp;charset=utf-8;base64,${bmp24.toString("base64").slice(0, 20)}\r\n${bmp24.toString("base64").slice(20)}`;
    const parsed = parseBase64DataUrl(wrapped);
    expect(parsed?.mimeType).toBe("image/bmp");
    expect(parsed?.bytes.equals(bmp24)).toBe(true);
  });

  test("T41.6: BMP attachment transcoding, blob/dataUrl cleanup, fs.readFile BMP preview, and restart token hydration", async () => {
    const tempRoot = createTempDir("anna-t41-bmp-restart-");
    const annaHome = join(tempRoot, ".anna");
    const bmpBytes = buildTestBmp({ width: 8, height: 6, bpp: 32, zeroAlpha: true });
    const bmpDataUrl = `data:image/bmp;base64,${bmpBytes.toString("base64")}`;

    // External workspace .bmp file for fs.readFile preview test
    const extBmpPath = join(tempRoot, "capture.bmp");
    writeFileSync(extBmpPath, bmpBytes);

    const daemon1 = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    const info1 = daemon1.start();

    try {
      const client1 = await TestWsClient.connect(info1.wsUrl, info1.token);

      // 1. fs.readFile transcodes .bmp → PNG dataUrl
      const readRes = await client1.call("fs.readFile", { path: extBmpPath });
      expect(readRes.kind).toBe("img");
      expect(readRes.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);
      const decodedPreview = Buffer.from(readRes.dataUrl!.slice("data:image/png;base64,".length), "base64");
      expect(isPngBuffer(decodedPreview)).toBe(true);

      // 2. chat.send with misnamed `.png` containing RAW BMP bytes + dead `blob:` previewUrl
      daemon1.driverFactory.setDriverOverride("claude", {
        id: "claude",
        runTurn: async () => ({
          text: "received image",
          externalSid: "sid-img-1",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        }),
      });
      const sent = await client1.call("chat.send", {
        channel: "anna",
        text: "看看这张 BMP 截图",
        attachments: [
          {
            id: "att-bmp-1",
            name: "screenshot-123.png", // misnamed .png carrying raw BMP bytes
            kind: "image",
            mimeType: "image/bmp",
            dataUrl: bmpDataUrl,
            previewUrl: "blob:nsh-ephemeral-123",
          },
        ],
      });

      const att1 = sent.message!.attachments![0]!;
      expect(att1.path && existsSync(att1.path)).toBe(true);
      expect(att1.path!.endsWith(".png")).toBe(true);
      expect(att1.mimeType).toBe("image/png");
      expect(att1.dataUrl).toBeUndefined(); // giant base64 stripped once on disk
      expect(att1.previewUrl?.startsWith(`${info1.httpUrl}/assets/uploads/`)).toBe(true);
      expect(att1.previewUrl).toContain(encodeURIComponent(info1.token));
      expect(isPngBuffer(readFileSync(att1.path!))).toBe(true);

      // Authenticated fetch works on boot #1
      const resp1 = await fetch(att1.previewUrl!);
      expect(resp1.status).toBe(200);
      expect(resp1.headers.get("content-type")).toBe("image/png");

      await client1.close();
      await daemon1.stop();

      // 3. Restart daemon (NEW port + NEW random authToken!) → chat.history & system.hello hydrate fresh previewUrl!
      const daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
      });
      const info2 = daemon2.start();
      expect(info2.token).not.toBe(info1.token);

      try {
        const client2 = await TestWsClient.connect(info2.wsUrl, info2.token);
        const hist = await client2.call("chat.history", { channel: "anna", limit: 20 });
        const humanMsg = hist.messages.find((m) => m.senderKind === "human" && m.attachments?.length);
        expect(humanMsg).toBeTruthy();
        const hydratedAtt = humanMsg!.attachments![0]!;
        expect(hydratedAtt.previewUrl?.startsWith(`${info2.httpUrl}/assets/uploads/`)).toBe(true);
        expect(hydratedAtt.previewUrl).toContain(encodeURIComponent(info2.token));

        // Fresh hydrated URL returns 200 OK (no 401 token mismatch!)
        const resp2 = await fetch(hydratedAtt.previewUrl!);
        expect(resp2.status).toBe(200);
        expect(isPngBuffer(Buffer.from(await resp2.arrayBuffer()))).toBe(true);

        // system.hello snapshot also hydrates recentAnnaMessages attachments
        const hello = await client2.call("system.hello", { lastSeqId: 0 });
        const snapMsg = hello.snapshot?.recentAnnaMessages.find((m) => m.attachments?.length);
        expect(snapMsg?.attachments?.[0]?.previewUrl).toContain(encodeURIComponent(info2.token));

        await client2.close();
      } finally {
        await daemon2.stop();
      }
    } finally {
      await daemon1.stop().catch(() => {});
    }
  }, 20_000);

  test("T41.7: Project budget limit is completely abolished & legacy per-project budget_fuse cards auto-cancel on startup", async () => {
    const tempRoot = createTempDir("anna-t41-budget-");
    const annaHome = join(tempRoot, ".anna");
    const repo = await createTestGitRepo(tempRoot, "NoProjCap");

    const daemon1 = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    const info1 = daemon1.start();

    try {
      const client1 = await TestWsClient.connect(info1.wsUrl, info1.token);
      const { project } = await client1.call("project.create", {
        name: "NoProjCap",
        rootPath: repo,
        orchestratorCli: "opencode",
      });
      // New projects default to 0 (unlimited, no hidden $5 cap)
      expect(project.costBudgetUsd).toBe(0);

      // Seed both a legacy per-project budget_fuse card (raise_budget_5) and a global budget_fuse card
      const legacyProjCard = daemon1.decisionGate.createCard({
        projectId: project.id,
        sourceKind: "budget_fuse",
        category: "费用预算熔断",
        riskLevel: "high",
        title: "项目 NoProjCap 已触达费用上限 ($16.32 / $15.00)",
        description: "legacy",
        options: [
          { id: "raise_budget_5", label: "临时提额 +$5.00 继续", sub: "legacy", rec: true },
          { id: "keep_paused", label: "保持暂停", sub: "legacy" },
        ],
      });
      const globalCard = daemon1.decisionGate.createCard({
        projectId: project.id,
        sourceKind: "budget_fuse",
        category: "全局预算熔断",
        riskLevel: "high",
        title: "全局预算已触达上限 ($30.00 / $25.00)",
        description: "global",
        options: [
          { id: "raise_global_budget_5", label: "全局提额 +$5.00 继续", sub: "global", rec: true },
          { id: "keep_paused", label: "保持暂停", sub: "global" },
        ],
      });

      await client1.close();
      await daemon1.stop();

      // Reopen daemon -> startup cleanup cancels ONLY the legacy per-project budget card!
      const daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
      });
      daemon2.start();
      try {
        expect(daemon2.repos.decisions.getById(legacyProjCard.card!.id)?.status).toBe("cancelled");
        expect(daemon2.repos.decisions.getById(globalCard.card!.id)?.status).toBe("pending");
      } finally {
        await daemon2.stop();
      }
    } finally {
      await daemon1.stop().catch(() => {});
    }
  });

  test("T41.8: De-Bot prompts contain zero residual Bot terminology", () => {
    const annaPrompt = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
    expect(annaPrompt).not.toMatch(/\bBots?\b/);
    expect(annaPrompt).not.toContain("项目 Bot");

    const captainPrompt = buildCaptainSystemPrompt({
      project: {
        id: "p1",
        name: "Alpha",
        slug: "alpha",
        rootPath: "C:/alpha",
        memoryVersion: 1,
        costSpentUsd: 0,
        costBudgetUsd: 0,
      } as never,
      globalMemory: [],
      projectMemory: [],
    });
    expect(captainPrompt).not.toMatch(/多Bot|\bBots?\b/);
  });

  test("T41.9: sub_agents.archived_at persistence, subagent.archiveCompleted RPC, and chat.newSession auto-archive", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const repoA = await createTestGitRepo(env.tempRoot, "WaveProjA");
      const repoB = await createTestGitRepo(env.tempRoot, "WaveProjB");
      const { project: projA } = await client.call("project.create", { name: "WaveProjA", rootPath: repoA });
      const { project: projB } = await client.call("project.create", { name: "WaveProjB", rootPath: repoB });

      const spawn = async (projectId: string, code: string) =>
        (
          await client.call("subagent.spawn", {
            projectId,
            code,
            taskTitle: `Task ${code}`,
            autoStart: false,
          })
        ).subAgent;

      const saOk = await spawn(projA.id, "W-OK");
      const saFailed = await spawn(projA.id, "W-FAIL");
      const saRunning = await spawn(projA.id, "W-RUN");
      const saReview = await spawn(projA.id, "W-REV");
      const saProjBOk = await spawn(projB.id, "W-B-OK");
      const saWaiting = await spawn(projB.id, "W-B-WAIT");

      expect(saOk.archivedAt).toBeNull();

      env.daemon.repos.subAgents.update(saOk.id, { status: "ok", merged: true });
      env.daemon.repos.subAgents.update(saFailed.id, { status: "failed" });
      env.daemon.repos.subAgents.update(saRunning.id, { status: "running" });
      env.daemon.repos.subAgents.update(saReview.id, { status: "review" });
      env.daemon.repos.subAgents.update(saProjBOk.id, { status: "ok", merged: true });
      env.daemon.repos.subAgents.update(saWaiting.id, { status: "waiting" });

      // 1. Manual subagent.archiveCompleted scoped to projA: archives W-OK & W-FAIL only, preserves W-RUN, W-REV & projB
      const manual = await client.call("subagent.archiveCompleted", { projectId: projA.id });
      expect(manual.archivedIds.sort()).toEqual([saOk.id, saFailed.id].sort());
      expect(manual.archivedAt).toBeGreaterThan(0);
      expect(env.daemon.repos.subAgents.getById(saOk.id)?.archivedAt).toBe(manual.archivedAt);
      expect(env.daemon.repos.subAgents.getById(saFailed.id)?.archivedAt).toBe(manual.archivedAt);
      expect(env.daemon.repos.subAgents.getById(saRunning.id)?.archivedAt).toBeNull();
      expect(env.daemon.repos.subAgents.getById(saReview.id)?.archivedAt).toBeNull();
      expect(env.daemon.repos.subAgents.getById(saProjBOk.id)?.archivedAt).toBeNull();

      // Verify subagent.updated broadcast carried archivedAt
      await waitUntil(
        () =>
          client.events.some(
            (e) =>
              e.type === "subagent.updated" &&
              e.payload.subAgent.id === saOk.id &&
              typeof e.payload.subAgent.archivedAt === "number",
          ),
        3000,
      );

      // 2. Global chat.newSession resets ANNA externalSid & auto-archives remaining non-running/non-review history across projects
      env.daemon.repos.settings.setAnnaExternalSid("old-anna-sid", "claude");

      const resetRes = await client.call("chat.newSession", { channel: "anna" });
      expect(resetRes.channel).toBe("anna");
      expect(env.daemon.repos.settings.get().annaExternalSid).toBeNull();
      expect(resetRes.archivedSubAgentIds).toContain(saProjBOk.id);
      expect(resetRes.archivedSubAgentIds).toContain(saWaiting.id);
      // Active running & review sub-agents MUST remain unarchived!
      expect(resetRes.archivedSubAgentIds).not.toContain(saRunning.id);
      expect(resetRes.archivedSubAgentIds).not.toContain(saReview.id);
      expect(env.daemon.repos.subAgents.getById(saRunning.id)?.archivedAt).toBeNull();
      expect(env.daemon.repos.subAgents.getById(saReview.id)?.archivedAt).toBeNull();

      // 3. Project chat.resetSession clears project's orchestratorExternalSid & archives its finished sub-agents
      env.daemon.repos.projects.update(projA.id, { orchestratorExternalSid: "old-cap-sid" });
      const saNewDone = await spawn(projA.id, "W-A-DONE2");
      env.daemon.repos.subAgents.update(saNewDone.id, { status: "discarded" });
      const projReset = await client.call("chat.resetSession", {
        channel: "project",
        projectId: projA.id,
      });
      expect(projReset.projectId).toBe(projA.id);
      expect(env.daemon.repos.projects.getById(projA.id)?.orchestratorExternalSid).toBeNull();
      expect(projReset.archivedSubAgentIds).toEqual([saNewDone.id]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
